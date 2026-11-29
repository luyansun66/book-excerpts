/** @vitest-environment jsdom */

import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import CloudSyncSection from '../CloudSyncSection'

const mocks = vi.hoisted(() => ({
  exportAllData: vi.fn(),
  pushAllData: vi.fn(),
}))

vi.mock('../../../supabase/client', () => ({
  getCurrentUser: vi.fn(async () => ({ id: 'user-1', email: 'reader@example.com' })),
  supabase: {
    auth: {
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
  },
  describeAuthError: vi.fn((error: unknown) =>
    error instanceof Error ? error.message : String(error),
  ),
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
}))

vi.mock('../../../supabase/sync', () => ({
  pushAllData: mocks.pushAllData,
  pullAllData: vi.fn(),
}))

vi.mock('../../../supabase/restore', () => ({
  restoreFromCloud: vi.fn(),
}))

vi.mock('../../../store', () => ({
  useApp: () => ({ refreshData: vi.fn(async () => {}) }),
}))

vi.mock('../../../db', () => ({
  exportAllData: mocks.exportAllData,
  replaceAllData: vi.fn(),
}))

beforeEach(() => {
  mocks.exportAllData.mockReset()
  mocks.pushAllData.mockReset()
  mocks.exportAllData.mockResolvedValue({
    exportDate: '2026-11-29T00:00:00.000Z',
    version: 1,
    categories: [],
    books: [],
    quotes: [],
  })
  mocks.pushAllData.mockResolvedValue(undefined)
})

describe('CloudSyncSection', () => {
  it('does not start two cloud backups when clicked twice before the first finishes', async () => {
    let finishExport!: () => void
    mocks.exportAllData.mockReturnValue(
      new Promise((resolve) => {
        finishExport = () =>
          resolve({
            exportDate: '2026-11-29T00:00:00.000Z',
            version: 1,
            categories: [],
            books: [],
            quotes: [],
          })
      }),
    )

    render(<CloudSyncSection />)
    const backupButton = await screen.findByRole('button', { name: '备份到云端' })

    act(() => {
      backupButton.click()
      backupButton.click()
    })

    await waitFor(() => expect(mocks.exportAllData).toHaveBeenCalledTimes(1))

    await act(async () => finishExport())
    await screen.findByText('✅ 同步成功')
    expect(mocks.pushAllData).toHaveBeenCalledTimes(1)
  })
})
