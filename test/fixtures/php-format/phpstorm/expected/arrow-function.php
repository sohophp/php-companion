<?php
$ids = array_map(fn(User $u): int => $u->id, $users);
