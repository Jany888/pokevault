export const isPublicSharePath = (pathname = '') =>
  pathname === '/u' || pathname.startsWith('/u/') || pathname.startsWith('/views/share/') || pathname.startsWith('/cart/share/')
