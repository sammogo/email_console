# Build notes

Points that agents noticed while building, to check before the first real use (EC-038).

| From | Point |
|---|---|
| EC-002 | The real Google sign-in window is untested, because tests block the internet. |
| EC-003 | When Firestore's free daily limit is used up, the app may say "Check your internet connection" instead of naming the limit. This depends on how the real service reports it. |
| EC-003 | Browser tests run only in Chromium. Try the panel once in Safari and Firefox. |
