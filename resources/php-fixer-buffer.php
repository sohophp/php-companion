<?php

declare(strict_types=1);

namespace PhpCsFixer;

// PHP CS Fixer 3.x's FileReader resolves this unqualified call in its own
// namespace. Only the selected file is overlaid. Finder, project configuration,
// and fixers still receive the original path and filesystem metadata.
function file_get_contents(string $path, ...$options)
{
    static $reported = false;
    if (!$options && isset($GLOBALS['sophp_fixer_buffer']) && realpath($path) === $GLOBALS['sophp_fixer_buffer'][0]) {
        if (!$reported) {
            $caller = debug_backtrace(DEBUG_BACKTRACE_IGNORE_ARGS, 4)[3] ?? [];
            if (($caller['class'] ?? '') === 'PhpCsFixer\\Runner\\Runner' && ($caller['function'] ?? '') === 'fixFile') {
                fwrite(STDERR, $GLOBALS['sophp_fixer_buffer'][2] . "\n");
                $reported = true;
            }
        }

        return $GLOBALS['sophp_fixer_buffer'][1];
    }

    return \file_get_contents($path, ...$options);
}

$path = realpath((string) getenv('SOPHP_INTERNAL_FIXER_BUFFER_PATH'));
$witness = getenv('SOPHP_INTERNAL_FIXER_BUFFER_WITNESS');
if (!$path || !$witness || !in_array('--dry-run', $argv, true)) {
    fwrite(STDERR, "Invalid SoPHP PHP CS Fixer buffer invocation.\n");
    exit(1);
}
$buffer = stream_get_contents(STDIN);
if ($buffer === false) {
    fwrite(STDERR, "Could not read the SoPHP PHP buffer.\n");
    exit(1);
}
$GLOBALS['sophp_fixer_buffer'] = [$path, $buffer, $witness];
unset($path, $buffer, $witness);
