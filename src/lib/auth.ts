import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';
import { GraphQLError } from 'graphql';
import jwt from 'jsonwebtoken';

let cachedSecret: string | undefined;
const ssmClient = new SSMClient({});

export async function getJwtSecret(): Promise<string> {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (cachedSecret) return cachedSecret;

  const paramName = process.env.JWT_SECRET_PARAM || '/blog/jwt-secret';
  const res = await ssmClient.send(
    new GetParameterCommand({ Name: paramName, WithDecryption: true })
  );
  const value = res.Parameter?.Value;
  if (!value) throw new Error(`Missing JWT secret in SSM parameter ${paramName}`);
  cachedSecret = value;
  return cachedSecret;
}

export async function verifyBearerToken(authHeader?: string): Promise<string | null> {
  if (!authHeader) return null;
  const [scheme, token] = authHeader.split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw new GraphQLError('Invalid Authorization header format', {
      extensions: { code: 'UNAUTHENTICATED' },
    });
  }

  try {
    const secret = await getJwtSecret();
    const payload = jwt.verify(token, secret) as jwt.JwtPayload;
    if (!payload.sub || typeof payload.sub !== 'string') {
      throw new GraphQLError('Token missing sub claim', {
        extensions: { code: 'UNAUTHENTICATED' },
      });
    }
    return payload.sub;
  } catch (err) {
    if (err instanceof GraphQLError) throw err;
    throw new GraphQLError('Invalid or expired token', {
      extensions: { code: 'UNAUTHENTICATED' },
    });
  }
}

export function requireUserId(userId?: string | null): string {
  if (!userId) {
    throw new GraphQLError('Authentication required', {
      extensions: { code: 'UNAUTHENTICATED' },
    });
  }
  return userId;
}
