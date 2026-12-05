"""Read current checklist ownership without rewriting legacy inventory."""

from sqlalchemy import func

from models import Binder, CardVariant, ChecklistEntry, CollectionItem


def checklist_variant_quantities(db, user_id, card_ids=None):
    query = db.query(
        CardVariant.card_id, CardVariant.name, func.sum(ChecklistEntry.owned_quantity),
    ).join(ChecklistEntry, ChecklistEntry.variant_id == CardVariant.id).join(
        Binder, Binder.id == ChecklistEntry.binder_id,
    ).filter(Binder.user_id == user_id, Binder.binder_type.in_(("collection", "binder", "deck")))
    if card_ids is not None:
        query = query.filter(CardVariant.card_id.in_(card_ids))
    quantities = {}
    for card_id, variant, quantity in query.group_by(CardVariant.card_id, CardVariant.name):
        quantities.setdefault(card_id, {})[variant] = max(int(quantity or 0), 0)
    return quantities


def owned_card_quantities(db, user_id):
    quantities = {
        card_id: max(int(quantity or 0), 0)
        for card_id, quantity in db.query(CollectionItem.card_id, func.sum(CollectionItem.quantity))
        .filter(CollectionItem.user_id == user_id).group_by(CollectionItem.card_id)
    }
    # Explicit checklist records, including zero owned copies, take precedence
    # over legacy inventory for that printing. Never count both sources twice.
    quantities.update({
        card_id: sum(variants.values())
        for card_id, variants in checklist_variant_quantities(db, user_id).items()
    })
    return quantities
