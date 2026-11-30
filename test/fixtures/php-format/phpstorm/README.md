# PhpStorm formatting reference

The expected files are the actual output of PhpStorm 2026.3.0.1 (PS-263.7307.352), Linux x64. An empty IDE profile used built-in defaults. The temporary directory had no project or EditorConfig settings. To refresh, copy the input PHP files to an empty directory, then run the following using that version.

```sh
phpstorm.sh format -allowDefaults -r /path/to/copied-input
```

Compare the results with the expected directory before replacing any files. The mixed template also has a separate runtime-output assertion.
