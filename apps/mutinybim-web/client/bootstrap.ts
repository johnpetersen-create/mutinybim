// A guest gets the walk and none of the editor.
if (['/book','/appointment','/meet/settings','/meet/link'].includes(location.pathname) || location.pathname === '/walk' || /^\/showcase(?:-preview)?\//.test(location.pathname)) void import('./GuestWalk')
else void import('./entry')
