import { Award, Bookmark, BookOpen, Layers3, Library, ListOrdered, Search, Tags } from 'lucide-react'
import TabNav from '../TabNav'
import { useAuth } from '../../contexts/AuthContext'
import { usePokedexVisibility } from '../PokedexVisibility'

export default function ChecklistNav() {
  const { user } = useAuth()
  const visibility = usePokedexVisibility()
  return <TabNav tabs={[
    { to: '/collection', label: 'Collections', icon: Library },
    { to: '/binders', label: 'Binders', icon: BookOpen },
    { to: '/graded', label: 'Graded Collection', icon: Award },
    { to: '/search', label: 'Card Search', icon: Search },
    { to: '/views', label: 'Saved views', icon: Bookmark },
    ...(user || visibility.data?.is_public ? [{ to: '/pokedex', label: 'Pokédex', icon: ListOrdered }] : []),
    ...(user ? [
      { to: '/decks', label: 'Decks', icon: Layers3 },
      { to: '/custom-entries', label: 'Custom Entries', icon: Tags },
    ] : []),
  ]} />
}
