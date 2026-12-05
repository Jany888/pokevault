import { useQuery } from '@tanstack/react-query'
import { Instagram, Mail, MessageCircle } from 'lucide-react'
import toast from 'react-hot-toast'
import { getPublicContacts } from '../api/client'
import DiscordIcon from './ui/DiscordIcon'

const icons = { discord: DiscordIcon, email: Mail, instagram: Instagram }
export default function HomeContacts() {
  const { data, isError } = useQuery({ queryKey: ['public-contacts'], queryFn: getPublicContacts, refetchInterval: 30000 })
  const contacts = !isError && Array.isArray(data?.contacts) ? data.contacts : []
  if (!contacts.length) return null
  return <section aria-label="Contact the collector" className="mt-7 rounded-2xl border border-border bg-bg-card p-4"><h2 className="mb-3 text-sm font-bold">Get in touch</h2><div className="flex flex-wrap gap-2">{contacts.map(contact => {
    const Icon = icons[contact.kind] || MessageCircle
    const content = <><Icon size={16} className="shrink-0" /><span className="min-w-0 truncate">{contact.kind === 'instagram' ? '@' : ''}{contact.value}</span></>
    return contact.href ? <a key={contact.kind} className="btn-ghost min-w-0 max-w-full text-xs" aria-label={`${contact.kind}: ${contact.value}`} href={contact.href} target={contact.kind === 'email' ? undefined : '_blank'} rel="noopener noreferrer">{content}</a> : <button key={contact.kind} type="button" className="btn-ghost min-w-0 max-w-full text-xs" title="Copy Discord username" onClick={async () => { try { await navigator.clipboard.writeText(contact.value); toast.success('Discord username copied') } catch { toast.error('Could not copy the username') } }}>{content}</button>
  })}</div></section>
}
