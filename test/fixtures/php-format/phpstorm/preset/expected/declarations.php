<?php

interface Token
{
}

trait Marker
{
}

class FastToken implements Token
{
}

function matchInput(
    ?FastToken $token,
    string     &$label,
    int        ...$options,
): void
{
}

class Handler
{
    public function __construct(
        #[Injected(scope: 'app')]
        private readonly object $service,
    )
    {
    }
}
