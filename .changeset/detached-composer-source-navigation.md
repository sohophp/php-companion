---
"@php-companion/language-server": patch
"@php-companion/semantic": patch
"php-companion": patch
---

Use a nested Composer project's autoload paths to associate source files outside the manifest directory with the correct project. Go to Definition can resolve both those local symbols and the project's vendor classes.

Resolve class names in PHP use statements as declared imports when navigating to their definitions.
