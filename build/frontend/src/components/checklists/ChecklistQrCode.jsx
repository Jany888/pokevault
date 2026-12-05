import { useEffect, useState } from 'react'
import { Download, QrCode } from 'lucide-react'
import { logFeatureEvent } from '../../api/client'

export default function ChecklistQrCode({ url, name, description = 'Scan to open this checklist with the same filters.', filename = 'checklist-qr.png' }) {
  const [qr, setQr] = useState(null)
  useEffect(() => {
    let active = true
    const generate = async () => {
      try {
        const { default: QRCode } = await import('qrcode')
        const image = await QRCode.toDataURL(url, {
          errorCorrectionLevel: 'M', width: 1024, margin: 4,
          color: { dark: '#000000', light: '#ffffff' },
        })
        if (active) setQr({ url, image })
        if (active) logFeatureEvent('qr', 'completed')
      } catch {
        if (active) logFeatureEvent('qr', 'failed')
        if (active) setQr({ url, error: true })
      }
    }
    generate()
    return () => { active = false }
  }, [url])

  // Never show or download a previous filter's code while its replacement loads.
  const current = qr?.url === url ? qr : null
  return <section aria-label="Share QR code" className="space-y-3 border-t border-border pt-4">
    <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary"><QrCode size={17} className="text-brand-red" aria-hidden="true" /> Scan QR code</h3>
    <p className="text-xs text-text-secondary">{description}</p>
    {current?.image ? <>
      <div className="mx-auto w-full max-w-64 rounded-xl border border-border bg-white p-3">
        <img src={current.image} alt={`QR code for ${name}`} width={1024} height={1024}
          className="aspect-square h-auto w-full [image-rendering:pixelated]" />
      </div>
      <a href={current.image} download={filename} className="btn-ghost w-full"><Download size={16} aria-hidden="true" /> Download QR code (PNG)</a>
    </> : current?.error ? <p role="alert" className="text-xs text-brand-red">Could not generate a QR code. Try shortening the card search, or copy the link instead.</p>
      : <p role="status" className="py-8 text-center text-xs text-text-muted">Generating QR code…</p>}
  </section>
}
