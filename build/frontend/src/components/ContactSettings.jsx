import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, Save } from 'lucide-react'
import toast from 'react-hot-toast'
import { getContacts, saveContacts, getApiErrorMessage } from '../api/client'

const labels = { discord: 'Discord', email: 'Email', instagram: 'Instagram' }
export default function ContactSettings() {
  const queryClient = useQueryClient(), [draft, setDraft] = useState(null)
  const { data, isError } = useQuery({ queryKey: ['contact-settings'], queryFn: getContacts })
  useEffect(() => { if (data) setDraft(data) }, [data])
  const save = useMutation({ mutationFn: () => saveContacts(draft), onSuccess: async value => { queryClient.setQueryData(['contact-settings'], value); await queryClient.invalidateQueries({ queryKey: ['public-contacts'] }); toast.success('Contact information saved') }, onError: error => toast.error(getApiErrorMessage(error)) })
  return <section aria-label="Homepage contact information" className="space-y-4 rounded-2xl border border-border bg-bg-card p-4 sm:p-5">
    <h2 className="text-base font-bold">Homepage contact information</h2><p className="text-xs text-text-muted">Contact values are saved in your local database, not in application source. Each option is hidden until you turn on its eye button and save. For a Discord profile link, enter its URL or numeric user ID; a plain username is copied instead.</p>
    {isError && <p role="alert" className="text-xs text-brand-red">Could not load contact information.</p>}
    {draft && Object.entries(labels).map(([kind, label]) => <div key={kind} className="flex items-end gap-2"><label className="min-w-0 flex-1 text-xs text-text-secondary">{label}<input type={kind === 'email' ? 'email' : 'text'} className="input mt-1 w-full" value={draft[kind]?.value || ''} maxLength={254} placeholder={kind === 'discord' ? 'Profile URL, numeric user ID, or username' : kind === 'instagram' ? '@username' : 'trainer@example.com'} onChange={event => setDraft({ ...draft, [kind]: { ...draft[kind], value: event.target.value } })} /></label><button type="button" className={`btn-ghost p-3 ${draft[kind]?.visible ? 'text-green' : 'text-red-500'}`} aria-label={`${draft[kind]?.visible ? 'Hide' : 'Show'} ${label} on Home`} aria-pressed={Boolean(draft[kind]?.visible)} onClick={() => setDraft({ ...draft, [kind]: { ...draft[kind], visible: !draft[kind]?.visible } })}>{draft[kind]?.visible ? <Eye size={17} className="text-green" /> : <EyeOff size={17} className="text-red-500" />}</button></div>)}
    <button type="button" className="btn-primary" disabled={!draft || save.isPending || isError} onClick={() => save.mutate()}><Save size={15} />Save contacts</button>
  </section>
}
