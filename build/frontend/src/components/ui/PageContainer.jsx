const WIDTH_CLASSES = {
  narrow: 'max-w-4xl',
  default: 'max-w-6xl',
  wide: 'max-w-7xl',
  full: 'max-w-none',
}

/**
 * Shared page horizontal rail and vertical rhythm wrapper.
 * Outer horizontal padding is owned by Layout.jsx so pages never accumulate
 * double horizontal padding on mobile or desktop.
 */
export default function PageContainer({
  size = 'default',
  className = '',
  children,
  ...props
}) {
  const widthClass = WIDTH_CLASSES[size] || WIDTH_CLASSES.default
  return (
    <div
      className={`mx-auto w-full ${widthClass} space-y-5 py-4 sm:py-6 ${className}`.trim()}
      {...props}
    >
      {children}
    </div>
  )
}
