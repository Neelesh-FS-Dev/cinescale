import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  type AuthResponse,
  type LoginRequest,
  type RegisterRequest,
  type User,
} from '@cinescale/contracts';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError, Errors } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtClaims } from './types';

const BCRYPT_COST = 10;

@Injectable()
export class AuthService {
  private dummyHash: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async register(input: RegisterRequest): Promise<AuthResponse> {
    const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
    try {
      const user = await this.prisma.user.create({
        data: { email: input.email.toLowerCase(), name: input.name, passwordHash },
      });
      return await this.issue(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw Errors.conflict('An account with this email already exists');
      }
      throw error;
    }
  }

  async login(input: LoginRequest): Promise<AuthResponse> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email.toLowerCase() },
    });
    // Compare against a dummy hash when the user is unknown, so response timing does not reveal
    // which emails are registered.
    const hash = user?.passwordHash ?? (await this.getDummyHash());
    const valid = await bcrypt.compare(input.password, hash);
    if (!user || !valid) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Email or password is incorrect');
    }
    return this.issue(user);
  }

  async currentUser(userId: string): Promise<User> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw Errors.notFound('User');
    return { id: user.id, email: user.email, name: user.name, role: user.role };
  }

  private async issue(user: {
    id: string;
    email: string;
    name: string;
    role: User['role'];
  }): Promise<AuthResponse> {
    const claims: JwtClaims = { sub: user.id, role: user.role };
    const accessToken = await this.jwt.signAsync(claims, {
      expiresIn: this.config.JWT_EXPIRES_IN_SECONDS,
    });
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.config.JWT_EXPIRES_IN_SECONDS,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    };
  }

  private async getDummyHash(): Promise<string> {
    this.dummyHash ??= await bcrypt.hash('timing-equaliser-not-a-password', BCRYPT_COST);
    return this.dummyHash;
  }
}
