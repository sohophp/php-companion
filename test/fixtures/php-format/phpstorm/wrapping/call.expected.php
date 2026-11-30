<?php

function dispatch(string $first, int $second, array $third): void
{
    send(
        $first,
        $second,
        $third
    );
    $builder->first()->second()->third();
    $task = new Task(
        $first,
        $second,
        $third
    );
}
