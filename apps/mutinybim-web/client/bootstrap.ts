// A guest gets the walk and none of the editor.
if (location.pathname === '/walk') void import('./GuestWalk')
else void import('./entry')
