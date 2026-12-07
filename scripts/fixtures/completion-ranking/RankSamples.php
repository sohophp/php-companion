<?php
namespace RankingSamples;

class Request
{
    public function getClientIp() {}
    public function getClientIps() {}
    public function getContent() {}
    public function getContentTypeFormat() {}
    public function getPreferredLanguage() {}
    public function get() {}
}

class ParameterBag
{
    public function all() {}
    public function add() {}
    public function get() {}
    public function has() {}
    public function keys() {}
}

class HeaderBag
{
    public function all() {}
    public function get() {}
    public function getDate() {}
    public function has() {}
    public function hasCacheControlDirective() {}
}

function get_post() {}
function get_post_meta() {}
function get_post_status() {}
function get_post_statuses() {}
function wp_get_attachment_image() {}
function wp_get_attachment_image_src() {}
function wp_get_attachment_metadata() {}

$request = new Request();
$parameters = new ParameterBag();
$headers = new HeaderBag();
