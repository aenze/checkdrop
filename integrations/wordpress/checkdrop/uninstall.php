<?php
if (!defined('WP_UNINSTALL_PLUGIN')) { exit; }
// Per-site configuration only. Never remove remote Checkdrop records on plugin deletion.
if (is_multisite()) {
    // A network-wide uninstall runs once; each site of the network has its own option.
    foreach (get_sites(array('fields' => 'ids', 'number' => 0)) as $site_id) {
        delete_blog_option($site_id, 'checkdrop_connection');
    }
} else {
    delete_option('checkdrop_connection');
}
