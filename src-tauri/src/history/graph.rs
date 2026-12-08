//! Assign ancestry ranks to verified Git commits and project the viewport's graph from them.
use super::ChronologyRow;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};

// Keep this drawing bound in step with GRAPH_LANES in the Canvas renderer.
const LANES: usize = 32;
// Long paths retain their real attachments and show an arrow at each end across this many rows.
const LONG_EDGE_ROWS: usize = 30;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct Path {
    rank: usize,
    start: usize,
    end: Reverse<usize>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Arrow {
    Up,
    Down,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
struct ArrowTarget {
    direction: Arrow,
    offset: usize,
    oid: String,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub(super) struct Line {
    from: usize,
    to: usize,
    color: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    arrow: Option<ArrowTarget>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Row {
    lane: usize,
    color: usize,
    incoming: Vec<Line>,
    outgoing_lane: usize,
    straight_exit: bool,
    omitted_parent: bool,
}

#[derive(Default)]
pub(super) struct Layout {
    pub(super) rows: Vec<Row>,
    pub(super) tail: Vec<Line>,
}

#[derive(Default)]
struct Events {
    starts: Vec<Path>,
    arrivals: Vec<Path>,
    opens: Vec<Path>,
    closes: Vec<Path>,
    omitted_parent: bool,
}

/// Checks cancellation during a bounded scan. Returns a Git cancellation error when requested.
fn check_cancel(index: usize, cancel: &AtomicBool) -> Result<(), String> {
    if index.is_multiple_of(1024) && cancel.load(Ordering::Relaxed) {
        return Err("git_cancelled".into());
    }
    Ok(())
}

/// Assigns an ancestry rank to each row of a complete filtered history using real first-parent order.
/// The lookup resolves full object IDs. Visits preferred reference tips before other heads.
/// Cancellation returns an error without changing the input.
fn ancestry_ranks(
    order: &[ChronologyRow],
    positions: &HashMap<&str, usize>,
    tips: &[&str],
    cancel: &AtomicBool,
) -> Result<Vec<usize>, String> {
    let mut is_head = vec![true; order.len()];
    for (index, row) in order.iter().enumerate() {
        check_cancel(index, cancel)?;
        for parent in &row.parents {
            if let Some(&parent_row) = positions.get(parent.as_str()) {
                is_head[parent_row] = false;
            }
        }
    }

    let unranked = usize::MAX;
    let mut ranks = vec![unranked; order.len()];
    let mut rank = 0;
    let mut assigned = 0;
    let mut pending = Vec::new();
    let preferred = tips.iter().filter_map(|oid| positions.get(oid).copied());
    let heads = (0..order.len()).filter(|&index| is_head[index]);
    // Give the selected branch the first rank even when another branch has a newer date.
    for head in preferred.chain(heads) {
        pending.push(head);
        while let Some(index) = pending.pop() {
            if ranks[index] != unranked {
                continue;
            }
            check_cancel(assigned, cancel)?;
            ranks[index] = rank;
            assigned += 1;
            let remaining = pending.len();
            for parent in order[index].parents.iter().rev() {
                if let Some(&parent_row) = positions.get(parent.as_str()) {
                    if ranks[parent_row] == unranked {
                        pending.push(parent_row);
                    }
                }
            }
            if pending.len() == remaining {
                rank += 1;
            }
        }
    }
    Ok(ranks)
}

/// Returns the last row position of a path, including a parent that has an older display index.
fn end(path: Path) -> usize {
    path.end.0
}

/// Returns whether this path is drawn only at its two real attachments. Has no side effects.
fn is_long(path: Path) -> bool {
    end(path) - path.start >= LONG_EDGE_ROWS
}

/// Returns the visible lanes of active paths and the commit at the specified row and ancestry rank.
/// The sweep state is read only, and coordinates equal to LANES are drawn outside the visible graph.
fn row_positions(
    active: &BTreeSet<Path>,
    index: usize,
    rank: usize,
) -> (usize, BTreeMap<Path, usize>) {
    let marker = Path {
        rank,
        start: index,
        end: Reverse(index),
    };
    let mut node_lane = active.range(..marker).take(LANES).count();
    let routes = active
        .iter()
        .copied()
        .take(LANES)
        .enumerate()
        .filter_map(|(lane, path)| {
            let lane = lane + usize::from(lane >= node_lane);
            (lane < LANES).then_some((path, lane))
        });
    let mut routes: BTreeMap<_, _> = routes.collect();

    // A descending arrow ends here. Give the visible commit the leftmost of their shared
    // slots so a temporary marker doesn't push its ancestry aside for this single row.
    if node_lane < LANES {
        let mut descending: Vec<_> = routes
            .iter()
            .filter(|&(&path, &lane)| lane < node_lane && path.start + 1 == index && is_long(path))
            .map(|(&path, &lane)| (path, lane))
            .collect();
        // Swap from right to left so multiple arrows retain their order and other paths stay put.
        descending.sort_unstable_by_key(|&(_, lane)| Reverse(lane));
        for (path, lane) in descending {
            routes.insert(path, std::mem::replace(&mut node_lane, lane));
        }
    }

    // At a shared destination, keep an existing line straight and place freshly exposed
    // arrow stubs to its right, without moving other destinations or the node.
    let arrival = index + 1;
    if routes
        .keys()
        .any(|&path| end(path) == arrival && is_long(path))
    {
        let mut ending: Vec<_> = routes
            .iter()
            .filter(|&(&path, _)| end(path) == arrival)
            .map(|(&path, &lane)| (path, lane))
            .collect();
        let mut lanes: Vec<_> = ending.iter().map(|(_, lane)| *lane).collect();
        lanes.sort_unstable();
        ending.sort_unstable_by_key(|&(path, lane)| (is_long(path), lane));
        for ((path, _), lane) in ending.into_iter().zip(lanes) {
            routes.insert(path, lane);
        }
    }
    (node_lane, routes)
}

/// Adds a segment between adjacent lanes and records the actual opposite endpoint of a cut edge.
/// Mutates only the provided lines, and skips paths lying entirely outside the visible graph.
fn add_line(
    lines: &mut Vec<Line>,
    from: usize,
    to: usize,
    path: Path,
    direction: Option<Arrow>,
    order: &[ChronologyRow],
) {
    if from >= LANES && to >= LANES {
        return;
    }
    if (from < LANES && to < LANES)
        || !lines.iter().any(|line| {
            line.from == from
                && line.to == to
                && line.arrow.as_ref().map(|target| target.direction) == direction
        })
    {
        // Positions and object IDs come from this exact filtered and sorted Git snapshot.
        let arrow = direction.map(|direction| {
            let offset = match direction {
                Arrow::Up => path.start,
                Arrow::Down => end(path),
            };
            ArrowTarget {
                direction,
                offset,
                oid: order[offset].oid.clone(),
            }
        });
        lines.push(Line {
            from,
            to,
            color: path.rank,
            arrow,
        });
    }
}

/// Returns a source lane from the previous row's node or pass-through paths, with an offscreen fallback.
fn previous_lane(path: Path, index: usize, node: usize, routes: &BTreeMap<Path, usize>) -> usize {
    if index > 0 && path.start == index - 1 {
        node
    } else {
        routes.get(&path).copied().unwrap_or(LANES)
    }
}

/// Projects the requested time-ordered rows and one edge frame after them.
/// Reads the complete ordered ancestry to keep tracks identical across pagination and direct jumps.
/// Cancellation returns an error. The input is never modified.
pub(super) fn layout(
    order: &[ChronologyRow],
    offset: usize,
    limit: usize,
    tips: &[&str],
    cancel: &AtomicBool,
) -> Result<Layout, String> {
    if offset >= limit || limit > order.len() {
        return Ok(Layout::default());
    }
    let positions: HashMap<_, _> = order
        .iter()
        .enumerate()
        .map(|(index, row)| (row.oid.as_str(), index))
        .collect();
    let ranks = ancestry_ranks(order, &positions, tips, cancel)?;

    // The previous row provides the entry coordinates. The following row provides the exact exit clip.
    let first = offset.saturating_sub(1);
    let last = limit.min(order.len() - 1);
    let mut window: Vec<_> = (first..=last).map(|_| Events::default()).collect();
    let mut active = BTreeSet::new();
    for (child, row) in order.iter().enumerate() {
        check_cancel(child, cancel)?;
        for parent in &row.parents {
            let Some(&parent) = positions.get(parent.as_str()) else {
                if (first..=last).contains(&child) {
                    window[child - first].omitted_parent = true;
                }
                continue;
            };
            // Display order can invert a true parent edge when a Git clock is skewed.
            let start = child.min(parent);
            let finish = child.max(parent);
            if start > last || finish < first || start == finish {
                continue;
            }
            let path = Path {
                rank: ranks[start].max(ranks[finish]),
                start,
                end: Reverse(finish),
            };
            if (first..=last).contains(&start) {
                window[start - first].starts.push(path);
            }
            if finish <= last {
                window[finish - first].arrivals.push(path);
            }
            // Rank only occupied rows. A long edge leaves the middle free for unrelated branches.
            let through = if is_long(path) {
                [start + 1..start + 2, finish - 1..finish]
            } else {
                [start + 1..finish, 0..0]
            };
            for span in through {
                if span.is_empty() || span.end <= first || span.start > last {
                    continue;
                }
                if span.start < first {
                    active.insert(path);
                } else {
                    window[span.start - first].opens.push(path);
                }
                if span.end <= last {
                    window[span.end - first].closes.push(path);
                }
            }
        }
    }

    let mut rows: Vec<Row> = Vec::with_capacity(limit - offset);
    let mut tail = Vec::new();
    let mut previous = BTreeMap::new();
    let mut previous_node = LANES;
    for (local, events) in window.iter().enumerate() {
        let index = local + first;
        for path in &events.closes {
            active.remove(path);
        }
        active.extend(events.opens.iter().copied());
        let (lane, current) = row_positions(&active, index, ranks[index]);
        let mut incoming = Vec::new();
        for (&path, &to) in &current {
            if is_long(path) && index == end(path) - 1 {
                continue; // The lower arrow starts at this row, with no incoming segment.
            }
            add_line(
                &mut incoming,
                previous_lane(path, index, previous_node, &previous),
                to,
                path,
                is_long(path).then_some(Arrow::Down),
                order,
            );
        }
        let mut arrivals = events.arrivals.clone();
        arrivals.sort_unstable();
        arrivals.dedup();
        for path in arrivals {
            add_line(
                &mut incoming,
                previous_lane(path, index, previous_node, &previous),
                lane,
                path,
                is_long(path).then_some(Arrow::Up),
                order,
            );
        }
        for (&path, &from) in &previous {
            if active.contains(&path) && !current.contains_key(&path) {
                add_line(&mut incoming, from, LANES, path, None, order);
            }
        }
        if previous_node < LANES && local > 0 {
            // One clipped line is enough when multiple newly opened paths leave the drawing area here.
            if let Some(path) = window[local - 1]
                .starts
                .iter()
                .find(|path| end(**path) > index && !current.contains_key(path))
            {
                add_line(
                    &mut incoming,
                    previous_node,
                    LANES,
                    *path,
                    is_long(*path).then_some(Arrow::Down),
                    order,
                );
            }
        }
        if let Some(previous_row) = rows.last_mut() {
            previous_row.outgoing_lane = incoming
                .iter()
                .map(|line| line.from.max(line.to))
                .max()
                .unwrap_or(previous_row.lane);
            previous_row.straight_exit = incoming
                .iter()
                .any(|line| line.from == previous_row.lane && line.to == previous_row.lane);
        }
        if index == limit {
            tail = incoming;
        } else if index >= offset {
            rows.push(Row {
                lane,
                color: ranks[index],
                incoming,
                outgoing_lane: lane,
                straight_exit: false,
                omitted_parent: events.omitted_parent,
            });
        }
        previous = current;
        previous_node = lane;
    }
    Ok(Layout { rows, tail })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Creates synthetic ordering rows from object labels and their real parents. Has no side effects.
    fn history(commits: &[(&str, &[&str])]) -> Vec<ChronologyRow> {
        commits
            .iter()
            .enumerate()
            .map(|(index, (oid, parents))| ChronologyRow {
                oid: (*oid).to_owned(),
                timestamp: -(index as i64),
                parents: parents.iter().map(|parent| (*parent).to_owned()).collect(),
                file_path: None,
            })
            .collect()
    }

    #[test]
    fn ranks_open_paths_together_with_the_node_and_keeps_the_same_page_boundaries() {
        let rows = history(&[
            ("merge", &["main", "feature"]),
            ("main", &["base"]),
            ("feature", &["left", "right"]),
            ("right", &["shared"]),
            ("middle", &["base"]),
            ("left", &["shared"]),
            ("shared", &["base"]),
            ("base", &[]),
        ]);
        let cancel = AtomicBool::new(false);
        let full = layout(&rows, 0, rows.len(), &[], &cancel).unwrap();
        assert_eq!(
            full.rows.iter().map(|row| row.lane).collect::<Vec<_>>(),
            [0, 0, 1, 2, 3, 1, 1, 0]
        );
        // When the left and right paths reach their common parent, the untouched route to base shifts left.
        assert!(full.rows[6].incoming.contains(&Line {
            from: 3,
            to: 2,
            color: 3,
            arrow: None,
        }));
        let jumped = layout(&rows, 4, 6, &[], &cancel).unwrap();
        assert_eq!(jumped.rows, full.rows[4..6]);
        assert_eq!(jumped.tail, full.rows[6].incoming);
    }

    #[test]
    fn prioritizes_the_checkout_even_when_the_other_tip_is_newer() {
        let rows = history(&[
            ("newer tip", &["common"]),
            ("checkout", &["common"]),
            ("common", &[]),
        ]);
        let cancel = AtomicBool::new(false);
        let by_date = layout(&rows, 0, rows.len(), &[], &cancel).unwrap();
        let checkout_first = layout(&rows, 0, rows.len(), &["checkout"], &cancel).unwrap();
        assert_eq!(by_date.rows[1].lane, 1);
        assert_eq!(checkout_first.rows[1].lane, 0);
        assert_eq!(checkout_first.rows[2].lane, 0);
    }

    #[test]
    fn keeps_only_arrow_ends_of_a_long_edge_across_page_boundaries() {
        const ROOT: usize = LONG_EDGE_ROWS + 3;
        // The unrelated rows occupy the center of the long edge without adding a fake connection.
        let mut rows = history(&[("start", &["root"])]);
        rows.extend((1..ROOT).map(|index| ChronologyRow {
            oid: format!("unrelated-{index}"),
            timestamp: -(index as i64),
            parents: Vec::new(),
            file_path: None,
        }));
        rows.extend(history(&[("root", &[])]));
        let cancel = AtomicBool::new(false);
        let full = layout(&rows, 0, rows.len(), &["start"], &cancel).unwrap();
        assert_eq!(
            full.rows[1].incoming[0].arrow,
            Some(ArrowTarget {
                direction: Arrow::Down,
                offset: ROOT,
                oid: "root".to_owned(),
            })
        );
        assert!(full.rows[2..ROOT].iter().all(|row| row.incoming.is_empty()));
        assert_eq!(
            full.rows[ROOT].incoming[0].arrow,
            Some(ArrowTarget {
                direction: Arrow::Up,
                offset: 0,
                oid: "start".to_owned(),
            })
        );
        let ending = layout(&rows, ROOT - 2, ROOT, &["start"], &cancel).unwrap();
        assert_eq!(ending.rows, full.rows[ROOT - 2..ROOT]);
        assert_eq!(ending.tail, full.rows[ROOT].incoming);
    }

    /// Checks that a down arrow yields its lane to the next independent chain, across a page seam too.
    #[test]
    fn places_a_down_arrow_beside_the_next_commit_and_its_straight_path() {
        const ROOT: usize = LONG_EDGE_ROWS + 3;
        let mut rows = history(&[
            ("start", &["root"]),
            ("next", &["next-parent"]),
            ("next-parent", &[]),
        ]);
        rows.extend((3..ROOT).map(|index| ChronologyRow {
            oid: format!("unrelated-{index}"),
            timestamp: -(index as i64),
            parents: Vec::new(),
            file_path: None,
        }));
        rows.extend(history(&[("root", &[])]));
        let cancel = AtomicBool::new(false);
        let full = layout(&rows, 0, rows.len(), &["start", "next"], &cancel).unwrap();

        assert_eq!(full.rows[1].lane, 0);
        assert_eq!(
            full.rows[1].incoming,
            [Line {
                from: 0,
                to: 1,
                color: 0,
                arrow: Some(ArrowTarget {
                    direction: Arrow::Down,
                    offset: ROOT,
                    oid: "root".to_owned(),
                }),
            }]
        );
        assert_eq!(full.rows[2].lane, 0);
        assert_eq!(
            full.rows[2].incoming,
            [Line {
                from: 0,
                to: 0,
                color: full.rows[1].color,
                arrow: None,
            }]
        );
        let page = layout(&rows, 1, 2, &["start", "next"], &cancel).unwrap();
        assert_eq!(page.rows, full.rows[1..2]);
        assert_eq!(page.tail, full.rows[2].incoming);
    }

    #[test]
    fn places_an_up_arrow_next_to_the_short_path_that_reaches_the_same_commit() {
        const ROOT: usize = LONG_EDGE_ROWS + 3;
        let mut rows = history(&[("long", &["root"])]);
        rows.extend((1..ROOT - 2).map(|index| ChronologyRow {
            oid: format!("other-{index}"),
            timestamp: -(index as i64),
            parents: Vec::new(),
            file_path: None,
        }));
        rows.extend(history(&[
            ("short", &["root"]),
            ("tip row", &[]),
            ("root", &[]),
        ]));
        let graph = layout(
            &rows,
            ROOT - 2,
            rows.len(),
            &["long", "short"],
            &AtomicBool::new(false),
        )
        .unwrap();
        let root = &graph.rows[2];
        assert!(
            root.incoming
                .iter()
                .any(|line| line.from == 0 && line.to == root.lane && line.arrow.is_none())
        );
        assert!(root.incoming.iter().any(|line| {
            line.from == 1
                && line.to == root.lane
                && line
                    .arrow
                    .as_ref()
                    .is_some_and(|arrow| arrow.direction == Arrow::Up && arrow.oid == "long")
        }));
    }

    #[test]
    fn preserves_a_clock_reversed_link_and_marks_filtered_parents_separately() {
        let rows = history(&[
            ("parent", &[]),
            ("unrelated", &[]),
            ("child", &["parent", "filtered"]),
        ]);
        let full = layout(&rows, 0, rows.len(), &[], &AtomicBool::new(false)).unwrap();
        let child = &full.rows[2];
        assert!(child.omitted_parent);
        assert!(!full.rows[1].omitted_parent);
        assert_eq!(
            child.incoming,
            [Line {
                from: 1,
                to: child.lane,
                color: child.color,
                arrow: None,
            }]
        );
    }
}
