import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'app:public';
/** Marks a route as unauthenticated. JwtAuthGuard and RbacGuard both honour it. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
