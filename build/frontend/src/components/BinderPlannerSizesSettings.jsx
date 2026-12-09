import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  createBinderPlannerSize,
  deleteBinderPlannerSize,
  getApiErrorMessage,
  getBinderPlannerSizes,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'

export default function BinderPlannerSizesSettings() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const isAdmin = user?.role === 'admin'
  const [name, setName] = useState('')
  const [cols, setCols] = useState('3')
  const [rows, setRows] = useState('3')
  const [pages, setPages] = useState('40')

  const { data: sizes = [] } = useQuery({
    queryKey: ['binder-planner-sizes'],
    queryFn: getBinderPlannerSizes,
    enabled: isAdmin,
  })

  const createMutation = useMutation({
    mutationFn: () => createBinderPlannerSize({
      name: name.trim(),
      cols: Number(cols),
      rows: Number(rows),
      pages: Number(pages),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['binder-planner-sizes'] })
      setName('')
      toast.success('Custom binder size added')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  const deleteMutation = useMutation({
    mutationFn: deleteBinderPlannerSize,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['binder-planner-sizes'] })
      toast.success('Custom binder size removed')
    },
    onError: error => toast.error(getApiErrorMessage(error)),
  })

  if (!isAdmin) return null

  const c = Number(cols) || 0
  const r = Number(rows) || 0
  const p = Number(pages) || 0
  const capacity = c * r * p
  const valid = name.trim().length > 0 && c >= 1 && c <= 8 && r >= 1 && r <= 8 && p >= 2 && p <= 200 && p % 2 === 0

  return (
    <section className="space-y-1" aria-label="Binder planner custom sizes">
      <div className="px-1 pt-2 pb-1">
        <h3 className="text-[11px] font-black uppercase tracking-[0.18em] text-text-muted">Binder Planner Sizes</h3>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-bg-card">
        <div className="space-y-3 px-4 py-3.5">
          <div className="flex items-start gap-2.5">
            <span className="rounded-xl border border-border bg-bg-elevated p-2 text-brand-red">
              <BookOpen size={18} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-text-primary">Custom binder sizes</p>
              <p className="text-xs text-text-muted">
                Create custom Width × Height pocket grids and page counts (even number of pages) to use in any Binder Planner.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {sizes.map(size => (
              <span
                key={size.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg-elevated px-3 py-1 text-xs text-text-secondary"
              >
                <span className="font-semibold text-text-primary">{size.name}</span>
                <span className="text-text-muted">· {size.cols}×{size.rows} · {size.pages}p ({size.capacity})</span>
                {!size.builtin && (
                  <button
                    type="button"
                    aria-label={`Delete ${size.name}`}
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate(size.id)}
                    className="ml-0.5 rounded-full p-0.5 text-text-muted transition-colors hover:text-brand-red"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                )}
              </span>
            ))}
          </div>

          <form
            className="grid gap-2.5 sm:grid-cols-5"
            onSubmit={event => {
              event.preventDefault()
              if (valid) createMutation.mutate()
            }}
          >
            <label className="text-xs text-text-muted sm:col-span-2">
              Size name
              <input
                className="input mt-1 w-full"
                placeholder="e.g. 5×4 Mega Binder"
                value={name}
                onChange={event => setName(event.target.value)}
              />
            </label>
            <label className="text-xs text-text-muted">
              Columns (1–8)
              <input
                type="number"
                min="1"
                max="8"
                className="input mt-1 w-full"
                value={cols}
                onChange={event => setCols(event.target.value)}
              />
            </label>
            <label className="text-xs text-text-muted">
              Rows (1–8)
              <input
                type="number"
                min="1"
                max="8"
                className="input mt-1 w-full"
                value={rows}
                onChange={event => setRows(event.target.value)}
              />
            </label>
            <label className="text-xs text-text-muted">
              Pages (even, 2–200)
              <input
                type="number"
                min="2"
                max="200"
                step="2"
                className="input mt-1 w-full"
                value={pages}
                onChange={event => setPages(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-5">
              <p className="text-xs text-text-muted">
                Capacity: <strong className="text-text-primary">{capacity > 0 ? `${capacity} cards` : '—'}</strong>
                {p > 0 && p % 2 !== 0 && <span className="ml-2 text-brand-red">Pages must be an even number.</span>}
              </p>
              <button
                type="submit"
                className="btn-secondary"
                disabled={!valid || createMutation.isPending}
              >
                <Plus size={14} aria-hidden="true" /> Add custom size
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  )
}
