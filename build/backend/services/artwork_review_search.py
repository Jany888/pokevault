"""Bounded regular-expression matching, used only by card-image review."""

from time import monotonic

import regex as regex_engine


class ArtworkReviewPattern:
    def __init__(self, pattern: str):
        if len(pattern) > 255:
            raise ValueError('Image review patterns must be 255 characters or fewer')
        try:
            self.pattern = regex_engine.compile(pattern, regex_engine.IGNORECASE)
        except (regex_engine.error, OverflowError, RecursionError) as error:
            raise ValueError(f'Invalid regular expression: {error}') from None
        self.remaining = 2.0

    def matches(self, fields):
        for field in fields:
            if field is None:
                continue
            started = monotonic()
            try:
                if self.remaining <= 0:
                    raise TimeoutError
                if self.pattern.search(str(field), timeout=min(.025, self.remaining)):
                    return True
            except TimeoutError:
                raise ValueError('Regex search took too long. Simplify the pattern or narrow the language or collection filter.') from None
            finally:
                # Database reads and JSON decoding between records are not regex
                # work. A large review queue must not time out a simple ^Normal$.
                self.remaining -= monotonic() - started
        return False
