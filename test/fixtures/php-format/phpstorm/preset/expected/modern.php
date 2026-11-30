<?php

namespace Layout;
#[Service('cache', enabled: true)]
final readonly class Catalog
{
    public function __construct(private Service $service, private string $name)
    {
    }

    public function load(int|string|null $id): array
    {
        return match ($id) {
            null => [],
            default => ['id' => $id, 'label' => $this->name],
        };
    }
}
