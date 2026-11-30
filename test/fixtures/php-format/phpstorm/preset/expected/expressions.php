<?php

use Vendor\Relevant;


$callback = function () {
};
$another = static function (): void {
};
register(function () {
}, static function (): void {
});
$reference = &$variable;
$second = &$object->value;
