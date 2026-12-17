import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, FolderOpen, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  createBinderPlannerSize,
  deleteBinderPlannerSize,
  getApiErrorMessage,
  getBinderPlannerSizes,
} from '../api/client'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import ArtworkManagerModal from './binder-planner/ArtworkManagerModal'

export default function BinderPlannerSizesSettings() {
  const { user } = useAuth()
  const { settings, updateSettings } = useSettings()
  const queryClient = useQueryClient()
  const isAdmin = user?.role === 'admin'
  const pokedexBinderMode = settings.pokedex_binder_mode === 'national' ? 'national' : 'per_generation'
  const [savingMode, setSavingMode] = useState(false)
  const [name, setName] = useState('')
  const [cols, setCols] = useState('3')
  const [rows, setRows] = useState('3')
  const [pages, setPages] = useState('40')
  const [artworkManagerOpen, setArtworkManagerOpen] = useState(false)

  const handleSelectPokedexMode = async mode => {
    if (mode === pokedexBinderMode || savingMode) return
    setSavingMode(true)
    try {
      await updateSettings({ pokedex_binder_mode: mode })
      queryClient.invalidateQueries({ queryKey: ['binder-planner-pokedex-mode'] })
      toast.success(mode === 'national' ? 'Pokédex set to one National binder' : 'Pokédex set to one binder per generation')
    } catch (error) {
      toast.error(getApiErrorMessage(error))
    } finally {
      setSavingMode(false)
    }
  }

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
    <section className="space-y-1" aria-label="Binder planner settings">
      <div className="px-1 pt-2 pb-1">
        <h3 className="text-[11px] font-black uppercase tracking-[0.18em] text-text-muted">Binder Planner</h3>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-bg-card">
        <div className="space-y-3 px-4 py-3.5">
          <div>
            <p className="text-sm font-semibold text-text-primary">Pokédex binder layout</p>
            <p className="text-xs text-text-muted">
              Choose whether the Pokédex uses one shared National binder or a separate binder next to each generation. Switching keeps all saved planners intact.
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Pokédex binder layout">
            {[
              {
                id: 'per_generation',
                title: 'Per generation',
                desc: 'Each collapsible generation has its own Pokémon | Binder Planner switch next to its title.',
              },
              {
                id: 'national',
                title: 'National Pokédex',
                desc: 'One shared binder for all generations, toggled from the top of the Pokédex page.',
              },
            ].map(option => {
              const active = pokedexBinderMode === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={savingMode}
                  onClick={() => handleSelectPokedexMode(option.id)}
                  className={`rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? 'border-brand-red bg-brand-red/10 text-text-primary'
                      : 'border-border bg-bg-elevated/50 text-text-secondary hover:border-border-hover'
                  }`}
                >
                  <p className="text-xs font-bold text-text-primary">{option.title}</p>
                  <p className="mt-0.5 text-[11px] text-text-muted">{option.desc}</p>
                </button>
              )
            })}
          </div>
        </div>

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

        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <FolderOpen size={15} className="text-brand-red" aria-hidden="true" />
              Artwork Manager
            </p>
            <p className="text-xs text-text-muted">
              Upload, rename, group, and remove cover and pocket artworks shared across all Binder Planners.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary shrink-0 text-xs"
            onClick={() => setArtworkManagerOpen(true)}
          >
            <FolderOpen size={14} aria-hidden="true" /> Open Artwork Manager
          </button>
        </div>
      </div>
      <ArtworkManagerModal
        isOpen={artworkManagerOpen}
        onClose={() => setArtworkManagerOpen(false)}
      />
    </section>
  )
}
