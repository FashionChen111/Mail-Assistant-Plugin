const ownerPeer = { principal: { kind: 'owner' } }

export function createOwnerWebServer(routes) {
  return {
    register(route) {
      if (routes.has(route.path)) throw new Error(`Duplicate route ${route.path}`)
      routes.set(route.path, {
        ...route,
        handler: (req, res, peer = ownerPeer) => route.handler(req, res, peer),
      })
      return () => routes.delete(route.path)
    },
  }
}
