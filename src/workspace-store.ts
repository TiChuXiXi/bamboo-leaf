// Retain lightweight window state and guard asynchronous snapshot publication.
import { defineStore } from 'pinia'
import { getWorkspace, pickWorkspace } from './ipc'
import type { WorkspaceSnapshot } from './ipc'

export const useWorkspace = defineStore('workspace', {
  state: () => ({
    snapshot: null as WorkspaceSnapshot | null,
    loading: true,
    refreshing: false,
    picking: false,
    error: '',
  }),
  actions: {
    /** Reads the caller's snapshot and updates the window's view. Returns after settling the IPC. */
    async refresh() {
      if (this.refreshing) return
      this.refreshing = true
      this.error = ''
      try {
        if (!this.snapshot) {
          // Let file browsing start from the bound root while the native Git and ripgrep probes settle.
          this.snapshot = await getWorkspace(true)
          this.loading = false
          if (!this.snapshot) return
        }
        this.snapshot = await getWorkspace()
      } catch (error) {
        this.error = String(error)
      } finally {
        this.refreshing = false
        this.loading = false
      }
    },
    /** Opens the native picker, then refreshes if this window was bound. Updates window status. */
    async pick() {
      if (this.picking) return
      this.picking = true
      this.error = ''
      try {
        if (await pickWorkspace()) await this.refresh()
      } catch (error) {
        this.error = String(error)
      } finally {
        this.picking = false
      }
    },
  },
})
