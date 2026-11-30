---
"@php-companion/language-server": patch
"@php-companion/project": patch
"php-companion": patch
---

In trusted workspaces, resolve missing type references and definitions from a sibling Composer project's production PSR-4 sources when a PHP file statically includes its vendor/autoload.php. Resolution follows the current document, including unsaved changes to the release path.
