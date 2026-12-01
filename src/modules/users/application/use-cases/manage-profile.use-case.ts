import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from 'src/shared/database/prisma.service';
import {
  EMAIL_SERVICE,
  EmailServicePort,
} from '../../../auth/domain/ports/email.port';
import { UpdateProfileDto } from '../../presentation/http/dto/update-profile.dto';

interface PendingProfilePayload {
  nombreCompleto?: string;
  numeroDocumento?: string;
  telefono?: string;
  correo?: string;
}

@Injectable()
export class ManageProfileUseCase {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_SERVICE)
    private readonly emailService: EmailServicePort,
  ) {}

  async getMyProfile(userId: number) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        nombreCompleto: true,
        numeroDocumento: true,
        correo: true,
        telefono: true,
        pendingProfileData: true,
        profileVerificationExpiresAt: true,
      },
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const tieneVerificacionPendiente = Boolean(
      user.pendingProfileData &&
        user.profileVerificationExpiresAt &&
        user.profileVerificationExpiresAt > new Date(),
    );

    const estadoRequisitos = this.evaluarRequisitosReserva(user);

    return {
      ...user,
      tieneVerificacionPendiente,
      perfilCompletoParaReservar: estadoRequisitos.completo,
      camposFaltantes: estadoRequisitos.faltantes,
    };
  }

  async requestProfileUpdate(userId: number, dto: UpdateProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const cambios: PendingProfilePayload = {};
    const resumen: string[] = [];

    if (
      dto.nombreCompleto !== undefined &&
      dto.nombreCompleto.trim() !== user.nombreCompleto
    ) {
      cambios.nombreCompleto = dto.nombreCompleto.trim();
      resumen.push(`Nombre completo: ${cambios.nombreCompleto}`);
    }

    if (
      dto.telefono !== undefined &&
      dto.telefono.trim() !== (user.telefono ?? '')
    ) {
      cambios.telefono = dto.telefono.trim();
      resumen.push(`Teléfono: ${cambios.telefono}`);
    }

    if (
      dto.numeroDocumento !== undefined &&
      dto.numeroDocumento.trim() !== user.numeroDocumento
    ) {
      const esProvisional =
        !user.numeroDocumento || user.numeroDocumento.startsWith('GOO-');
      if (!esProvisional) {
        throw new BadRequestException(
          'Tu documento de identidad ya está registrado y no puede modificarse',
        );
      }

      const docLimpio = dto.numeroDocumento.trim();
      const docOcupado = await this.prisma.user.findFirst({
        where: { id: { not: userId }, numeroDocumento: docLimpio },
      });
      if (docOcupado) {
        throw new ConflictException(
          'Ese número de documento ya está asociado a otra cuenta en FarmaSync',
        );
      }

      cambios.numeroDocumento = docLimpio;
      resumen.push(`Documento de identidad: ${cambios.numeroDocumento}`);
    }

    if (
      dto.correo !== undefined &&
      dto.correo.trim().toLowerCase() !== user.correo.toLowerCase()
    ) {
      const correoLimpio = dto.correo.trim().toLowerCase();
      const correoOcupado = await this.prisma.user.findFirst({
        where: { id: { not: userId }, correo: correoLimpio },
      });
      if (correoOcupado) {
        throw new ConflictException(
          'Ese correo electrónico ya está registrado en otra cuenta',
        );
      }

      cambios.correo = correoLimpio;
      resumen.push(`Correo electrónico: ${cambios.correo}`);
    }

    if (resumen.length === 0) {
      throw new BadRequestException(
        'No detectamos cambios nuevos respecto a tus datos actuales',
      );
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const correoDestino = cambios.correo ?? user.correo;

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        pendingProfileData: cambios as unknown as Prisma.InputJsonValue,
        profileVerificationToken: token,
        profileVerificationExpiresAt: expiresAt,
      },
    });

    await this.emailService.sendProfileVerificationEmail(
      correoDestino,
      cambios.nombreCompleto ?? user.nombreCompleto,
      token,
      resumen,
    );

    return {
      message: `Enviamos un enlace de verificación a ${correoDestino}. Haz clic en el enlace para confirmar tus datos.`,
      correoDestino,
      resumenCambios: resumen,
    };
  }

  async confirmProfileVerification(token: string) {
    if (!token?.trim()) {
      throw new BadRequestException('El token de verificación es obligatorio');
    }

    const user = await this.prisma.user.findUnique({
      where: { profileVerificationToken: token.trim() },
    });

    if (!user || !user.pendingProfileData) {
      throw new NotFoundException(
        'El enlace de verificación no es válido o ya fue utilizado',
      );
    }

    if (
      !user.profileVerificationExpiresAt ||
      user.profileVerificationExpiresAt < new Date()
    ) {
      throw new BadRequestException(
        'El enlace de verificación ha expirado. Solicita nuevamente el cambio desde Mi perfil.',
      );
    }

    const pendientes = user.pendingProfileData as PendingProfilePayload;

    const actualizado = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        ...(pendientes.nombreCompleto
          ? { nombreCompleto: pendientes.nombreCompleto }
          : {}),
        ...(pendientes.numeroDocumento
          ? { numeroDocumento: pendientes.numeroDocumento }
          : {}),
        ...(pendientes.telefono ? { telefono: pendientes.telefono } : {}),
        ...(pendientes.correo ? { correo: pendientes.correo } : {}),
        pendingProfileData: Prisma.DbNull,
        profileVerificationToken: null,
        profileVerificationExpiresAt: null,
      },
      select: {
        id: true,
        nombreCompleto: true,
        numeroDocumento: true,
        correo: true,
        telefono: true,
      },
    });

    return {
      message: 'Tus datos personales fueron verificados y actualizados correctamente.',
      usuario: actualizado,
    };
  }

  evaluarRequisitosReserva(user: {
    nombreCompleto?: string | null;
    numeroDocumento?: string | null;
    telefono?: string | null;
    correo?: string | null;
  }) {
    const faltantes: string[] = [];

    if (!user.nombreCompleto || user.nombreCompleto.trim().length < 3) {
      faltantes.push('Nombre completo');
    }
    if (
      !user.numeroDocumento ||
      user.numeroDocumento.startsWith('GOO-') ||
      !/^\d{6,12}$/.test(user.numeroDocumento.trim())
    ) {
      faltantes.push('Documento de identidad válido');
    }
    if (
      !user.telefono ||
      !/^\d{7,15}$/.test(user.telefono.replace(/\s+/g, ''))
    ) {
      faltantes.push('Teléfono');
    }
    if (!user.correo || !user.correo.includes('@')) {
      faltantes.push('Correo electrónico');
    }

    return {
      completo: faltantes.length === 0,
      faltantes,
    };
  }
}