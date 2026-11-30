<?php

namespace Styles;

use Vendor\Demo;


class Options
{
    function values(Demo | string $value): array
    {
        $first = [
            'a'      => 1,
            'longer' => 2,
        ];
        $label = (string)$value . 'x';
        try {
            call();
        } catch (First | Second $e) {
            report($e);
        }
        return $first;
    }
}
