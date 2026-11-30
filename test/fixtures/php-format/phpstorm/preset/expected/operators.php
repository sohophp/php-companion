<?php
function mix(?string $argument): string
{
    return (string)$argument . '-' . ($argument ?? 'none');
}

$value = $ready ? ($a + $b) : $c;
