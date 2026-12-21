### Fixed

- X search returns results. Grok joins its progress notes with the answer, and the search tool rejected the joined text as "could not return a structured result". When a reply does not end with an answer, the error now says whether Grok stopped early or its reply did not fit the answer format.

## Maintenance review

Grok plugin only. Search validates Grok's `structuredOutput` as an object only, and otherwise reads the last object of a reply made only of JSON objects, and only when the turn ended normally. Any other reply is an error whose reason the tool writes itself; Grok's free text does not reach the calling agent. Cases were added to the existing X search suite for `structuredOutput` that is not an object and for replies that hold a progress note but no answer. The search reply shape was read by hand from a signed-in Grok 1.0.116. Updated the Grok inventory entry. The README overview and onboarding are unchanged.
