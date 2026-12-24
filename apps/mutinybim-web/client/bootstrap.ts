// The anonymous page never boots the editor, registers add-ons or opens a sync connection.
if (location.pathname === '/walk') void import('./GuestWalk')
else void import('./entry')
