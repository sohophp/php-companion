<?php

function dispatch($short, $mediumSizedParameter,
    $thirdParameterWithLongName,
    $anotherLongParameter): void
{
    send($short,
        $mediumSizedParameter,
        $thirdParameterWithLongName,
        $anotherLongParameter);
    $builder->first($short)
        ->processWithAMuchLongerMethod($mediumSizedParameter)
        ->third($anotherLongParameter);
}
