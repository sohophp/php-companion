<?php

namespace Styles;

use Vendor\Demo;
class Example {
  public function combine(Demo $value): string {
    return (string)$value."-";
  }
}
