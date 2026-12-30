// A guest gets the walk and none of the editor.
if (location.pathname === '/walk' || /^\/showcase(?:-preview)?\//.test(location.pathname)) void import('./GuestWalk')
else void import('./entry')
