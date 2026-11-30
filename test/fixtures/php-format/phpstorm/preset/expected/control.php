<?php
foreach ($items as $key => $item) {
    if ($item === null) {
        continue;
    } elseif ($key === 'skip') {
        break;
    } else {
        echo $item;
    }
}
try {
    run();
} catch (First|Second $e) {
    recover($e);
} finally {
    finish();
}
$make = static function (int $value) use ($extra): int {
    return $value + $extra;
};
