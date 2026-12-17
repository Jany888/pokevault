import Modal from '../ui/Modal'
import ArtworkManagerPanel from './ArtworkManagerPanel'

export default function ArtworkManagerModal({
  isOpen,
  onClose,
  onSelectArtwork = null,
  selectedArtworkId = '',
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Artwork Manager"
      size="2xl"
      className="lg:min-h-[78vh] lg:max-h-[92vh]"
    >
      <div className="space-y-4 p-4 sm:p-6">
        <ArtworkManagerPanel
          compact
          selectedArtworkId={selectedArtworkId}
          onSelectArtwork={
            onSelectArtwork
              ? art => {
                  onSelectArtwork(art)
                  onClose()
                }
              : null
          }
        />
        <div className="flex justify-end border-t border-border pt-3">
          <button type="button" className="btn-secondary text-xs" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  )
}
