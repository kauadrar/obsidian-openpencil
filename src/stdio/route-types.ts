// The routing decision type, shared by route.ts and the router. Types only, so importing it adds no runtime code.
export type Route = { kind: 'live' } | { kind: 'disk' } | { kind: 'unavailable'; message: string }
