import sink from './.output/server/index.mjs'

export default {
  ...sink,
  fetch(request, env, context) {
    const url = new URL(request.url)
    if (url.hostname === 'sink.kala.games' && url.pathname === '/')
      return Response.redirect(new URL('/dashboard/links', url), 302)
    return sink.fetch(request, env, context)
  },
}
