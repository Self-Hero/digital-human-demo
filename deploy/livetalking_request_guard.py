"""Production API boundary: no HTTP avatar provisioning or static file serving."""
import re
from aiohttp import web

RUNTIME = {
    '/offer': {'POST'}, '/whep': {'POST'}, '/sse': {'GET'},
    '/human': {'POST'}, '/humanaudio': {'POST'}, '/humanpcm': {'GET'},
    '/interrupt_talk': {'POST'}, '/is_speaking': {'POST'},
    '/set_audiotype': {'POST'},
}


def permitted(path, method, remote):
    if path == '/api/admin/sessions':
        return method == 'GET' and remote in ('127.0.0.1', '::1')
    if re.fullmatch(r'/session/[A-Za-z0-9][A-Za-z0-9._-]{0,63}', path):
        return method == 'DELETE'
    return method in RUNTIME.get(path, set())


@web.middleware
async def production_request_guard(request, handler):
    if not permitted(request.path, request.method, request.remote):
        raise web.HTTPForbidden(text='Endpoint disabled in production')
    return await handler(request)
