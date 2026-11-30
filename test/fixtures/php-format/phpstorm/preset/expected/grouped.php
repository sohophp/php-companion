<?php

namespace Example;

use Vendor\Product\{One, Two as Alias};
use function Vendor\util;
use const Vendor\DEFAULT_ID;

class Config
{
    public int $page = 1, $limit = 20;
    public const string KEY = 'value';

    function get(): array
    {
        return array(
            'value' => 1,
            'key' => 2
        );
    }
}
