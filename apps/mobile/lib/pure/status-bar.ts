/** Screens whose top edge is light: they need dark status bar icons. Every other screen has a green header. */
const LIGHT_TOP = ['/pilgrims', '/bookings', '/finance', '/login', '/signup', '/forgot-password'];

/** Status bar icon colour for a route path as expo-router reports it (route groups are already removed). */
export function statusBarStyle(path: string): 'light' | 'dark' {
  return path === '/' || LIGHT_TOP.includes(path) ? 'dark' : 'light';
}
