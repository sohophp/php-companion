<?php

class Widget
{
    /**
     * Summary.
     * @param array<string,int> $items Known items.
     * @return string Current output.
     */
    public function render(array $items): string
    {
        // Keep the cache key readable.
        $key = "site:" . count($items);
        return $key;
    }
}
