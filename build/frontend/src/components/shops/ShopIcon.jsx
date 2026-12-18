import { Flame, Gem, Package, Shield, ShoppingBag, Sparkles, Star, Store, Tag, Zap } from 'lucide-react'

export const SHOP_ICON_OPTIONS = [
  { id: 'store', label: 'Store', Icon: Store },
  { id: 'shopping-bag', label: 'Shopping Bag', Icon: ShoppingBag },
  { id: 'sparkles', label: 'Sparkles', Icon: Sparkles },
  { id: 'tag', label: 'Tag', Icon: Tag },
  { id: 'package', label: 'Package', Icon: Package },
  { id: 'flame', label: 'Flame', Icon: Flame },
  { id: 'zap', label: 'Zap', Icon: Zap },
  { id: 'shield', label: 'Shield', Icon: Shield },
  { id: 'gem', label: 'Gem', Icon: Gem },
  { id: 'star', label: 'Star', Icon: Star },
]

const ICON_MAP = Object.fromEntries(SHOP_ICON_OPTIONS.map(({ id, Icon }) => [id, Icon]))

export default function ShopIcon({ icon = 'store', size = 20, className = '' }) {
  const Builtin = ICON_MAP[icon]
  if (Builtin) return <Builtin size={size} className={className} aria-hidden="true" />
  if (icon && typeof icon === 'string') {
    return <span className={`inline-flex items-center justify-center leading-none ${className}`} style={{ fontSize: `${Math.max(14, size)}px` }} aria-hidden="true">{icon}</span>
  }
  return <Store size={size} className={className} aria-hidden="true" />
}
