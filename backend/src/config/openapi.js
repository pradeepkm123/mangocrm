import { z } from 'zod';
import routes from '../routes/index.js';
import { requireSuperAdmin } from '../middleware/auth.js';

/**
 * Builds the OpenAPI 3.1 document by introspecting the mounted router, so every implemented
 * endpoint is documented. Request schemas come from the same zod validators used at runtime.
 */
function toJson(schema, io = 'input') {
  try { return z.toJSONSchema(schema, { io, unrepresentable: 'any' }); } catch { return { type: 'object' }; }
}

function build() {
  const paths = {};
  let authed = false;
  for (const layer of routes.stack) {
    if (!layer.route) {
      if (layer.name === 'requireAuth' || layer.handle?.name === 'requireAuth') authed = true;
      continue;
    }
    const path = '/api/v1' + layer.route.path.replace(/:(\w+)/g, '{$1}');
    const tag = layer.route.path.split('/')[1] || 'general';
    for (const method of Object.keys(layer.route.methods)) {
      const handlers = layer.route.stack.map((s) => s.handle);
      const v = handlers.find((h) => h.schemas)?.schemas;
      const perms = handlers.find((h) => h.permissions)?.permissions;
      const superAdmin = handlers.includes(requireSuperAdmin);
      const note = handlers.find((h) => h.note)?.note; // a route's own extra rule, in words (e.g. the Super Admin of a company only)
      const params = [...layer.route.path.matchAll(/:(\w+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
      if (v?.query) {
        const js = toJson(v.query);
        for (const [name, schema] of Object.entries(js.properties || {})) params.push({ name, in: 'query', required: (js.required || []).includes(name), schema });
      }
      const op = {
        tags: [tag],
        summary: `${method.toUpperCase()} ${layer.route.path}`,
        description: superAdmin ? 'Super Admin only (any other account gets 403)' : perms ? `Requires permission: ${perms.join(', ')}${note ? `. ${note}` : ''}` : authed ? 'Requires authentication' : 'Public',
        parameters: params.length ? params : undefined,
        security: authed ? [{ bearer: [] }] : [],
        responses: {
          200: { description: 'Success — `{ data, meta? }`' },
          401: { description: 'Not authenticated' }, 403: { description: 'Missing permission' },
          404: { description: 'Not found (or not visible to this tenant/user)' }, 422: { description: 'Validation error' },
        },
      };
      if (v?.body) op.requestBody = { required: true, content: { 'application/json': { schema: toJson(v.body) } } };
      if (layer.route.path === '/leads/import') op.requestBody = { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } } } };
      (paths[path] ||= {})[method] = op;
    }
  }
  return {
    openapi: '3.1.0',
    info: { title: 'CRM API', version: '1.0.0', description: 'Multi-tenant CRM REST API. Tenant is always derived from the access token — never from request input. Money values are integer paise in responses; request bodies take rupees.' },
    servers: [{ url: '/' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
    paths,
  };
}

export const openapi = build();
