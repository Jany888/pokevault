"""Resume a paced, metadata-only TCG Collector assignment audit.

Run from the backend working directory (or inside the app container):
  python scripts/audit_card_sets.py --languages en ja
  python scripts/audit_card_sets.py --languages en ja --apply
Checkpoints are retained after a source refusal. Retry later with the same
directory; do not delete checkpoints unless the upstream catalogue changed.
"""
import argparse
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--languages', nargs='+', default=['en', 'ja'])
    parser.add_argument('--checkpoint-dir', default=os.getenv('DATA_DIR', '/app/data') + '/set-assignment-audit')
    parser.add_argument('--apply', action='store_true', help='Apply only after every requested language is completely verified; creates a DB backup first')
    args = parser.parse_args()
    from services.catalogue_assignment_audit import audit_assignments
    from services.primary_set_repair import repair_primary_sets
    from services.tcgcollector import REGIONS
    from database import engine
    if any(lang not in REGIONS for lang in args.languages):
        parser.error('Unsupported catalogue language')
    try:
        result = audit_assignments(args.languages, args.checkpoint_dir,
            lambda **value: print(json.dumps(value), flush=True))
    except Exception as error:
        print(f'Audit paused: {error}. Checkpoints retained; no assignments applied.', file=sys.stderr)
        return 1
    print(json.dumps(repair_primary_sets(engine, catalogue=result, apply=args.apply), indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
