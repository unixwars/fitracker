import { signout, type AuthEnv } from '../../../src/lib/server/authRoutes'

export const onRequestPost = ({ request, env }: { request: Request; env: AuthEnv }) => signout(request, env)
