import { callback, type AuthEnv } from '../../../src/lib/server/authRoutes'

export const onRequestGet = ({ request, env }: { request: Request; env: AuthEnv }) => callback(request, env)
