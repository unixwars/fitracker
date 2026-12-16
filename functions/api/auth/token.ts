import { token, type AuthEnv } from '../../../src/lib/server/authRoutes'

export const onRequestPost = ({ request, env }: { request: Request; env: AuthEnv }) => token(request, env)
