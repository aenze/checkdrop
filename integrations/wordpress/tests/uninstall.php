<?php
// Isolated contract test of uninstall.php for a single site and a multisite network.
define('WP_UNINSTALL_PLUGIN', true);
$multisite = false; $deleted = array();
function is_multisite() { global $multisite; return $multisite; }
function get_sites($args) { return array(1, 2, 7); }
function delete_option($name) { global $deleted; $deleted[] = array(0, $name); return true; }
function delete_blog_option($site, $name) { global $deleted; $deleted[] = array($site, $name); return true; }
function check($condition, $message) { if (!$condition) { throw new Exception($message); } }

include __DIR__ . '/../checkdrop/uninstall.php';
check($deleted === array(array(0, 'checkdrop_connection')), 'Single site option removed');

$multisite = true; $deleted = array();
include __DIR__ . '/../checkdrop/uninstall.php';
check($deleted === array(array(1, 'checkdrop_connection'), array(2, 'checkdrop_connection'), array(7, 'checkdrop_connection')), 'Every site of the network cleaned');
echo "WordPress uninstall contract: PASS\n";
