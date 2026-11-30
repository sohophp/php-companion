# PhpStorm formatting reference

The expected files are the actual output of PhpStorm 2026.3.0.1 (PS-263.7307.352), Linux x64. An empty IDE profile used built-in defaults. The temporary directory had no project or EditorConfig settings. To refresh, copy the input PHP files to an empty directory, then run the following using that version.

```sh
phpstorm.sh format -allowDefaults -r /path/to/copied-input
```

Compare the results with the expected directory before replacing any files. The mixed template also has a separate runtime-output assertion.

The `preset` subdirectory contains additional input/output pairs captured with the same PhpStorm build. They cover PHPDoc, catch unions, grouped imports and member spacing, named arguments in attributes, cast/ternary spacing, empty declarations and multiline parameters. The `phpstorm` layout preset is compared byte for byte.

The `project-style` pairs use `format -s /path/to/Project.xml` with the supplied `EditorConfig` installed as `.editorconfig`. The nested test adds `NestedEditorConfig` in its source directory. These compare precedence, spacing, indentation, brace style and array alignment against PhpStorm's output.

The `wrapping` pairs use the supplied `Project.xml`. `declaration` uses the project scheme alone. `call` and `long` use `CallEditorConfig` and `LongEditorConfig` respectively as a local `.editorconfig`. The fixtures cover separate declaration, call, constructor and chained wrapping policies.
