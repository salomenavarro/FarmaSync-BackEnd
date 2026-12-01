import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/shared/database/prisma.service';
import { formatearFechaHoraColombia } from 'src/shared/utils/colombia-time.util';
import { NotificationsService } from '../../../notifications/application/services/notifications.service';
import { ReservationRules } from '../../domain/entities/reservation-rules.entity';
import { CreateReservationDto } from '../../presentation/http/dto/create-reservation.dto';

@Injectable()
export class CreateReservationUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async execute(userId: number, dto: CreateReservationDto) {
    // 1. Validar límite máximo de 5 reservas activas simultáneas por cuenta
    const activasCount = await this.prisma.reserva.count({
      where: {
        userId,
        estado: { in: ['PENDIENTE', 'LISTA_PARA_RETIRO'] },
      },
    });

    if (activasCount >= ReservationRules.MAX_RESERVAS_ACTIVAS) {
      throw new BadRequestException(
        `Has alcanzado el límite máximo de ${ReservationRules.MAX_RESERVAS_ACTIVAS} reservas activas simultáneas`,
      );
    }

    // 2. Validar titular y beneficiario (si aplica Plan Familiar)
    const titular = await this.prisma.user.findUnique({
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

    if (!titular) {
      throw new NotFoundException('Usuario titular no encontrado');
    }

    const tieneCambioSinVerificar = Boolean(
      titular.pendingProfileData &&
        titular.profileVerificationExpiresAt &&
        titular.profileVerificationExpiresAt > new Date(),
    );

    if (tieneCambioSinVerificar) {
      throw new BadRequestException(
        'Tienes una actualización de datos pendiente por verificar. Revisa tu correo y haz clic en el enlace de confirmación antes de solicitar medicamentos.',
      );
    }

    const nombreOk = Boolean(titular.nombreCompleto && titular.nombreCompleto.trim().length >= 3);
    const docOk =
      Boolean(titular.numeroDocumento) &&
      !titular.numeroDocumento.startsWith('GOO-') &&
      /^\d{6,12}$/.test(titular.numeroDocumento.trim());
    const telOk =
      Boolean(titular.telefono) &&
      /^\d{7,15}$/.test((titular.telefono ?? '').replace(/\s+/g, ''));
    const correoOk = Boolean(titular.correo && titular.correo.includes('@'));

    if (!nombreOk || !docOk || !telOk || !correoOk) {
      throw new BadRequestException(
        'Necesitas llenar y verificar tus datos obligatorios en "Mi perfil" (nombre completo, documento de identidad válido, teléfono y correo electrónico) para poder pedir medicamentos.',
      );
    }

    let documentoBeneficiario = titular.numeroDocumento;

    if (dto.dependienteId) {
      const dependiente = await this.prisma.dependiente.findUnique({
        where: { id: dto.dependienteId },
      });

      if (!dependiente || !dependiente.activo) {
        throw new NotFoundException('El integrante del Plan Familiar no existe o está inactivo');
      }

      if (dependiente.titularId !== userId) {
        throw new ForbiddenException(
          'El beneficiario seleccionado no pertenece a tu Plan Familiar',
        );
      }

      documentoBeneficiario = dependiente.numeroDocumento;
    }

    // 3. Validar existencia de sede y medicamento
    const [sede, medicamento] = await Promise.all([
      this.prisma.sede.findUnique({ where: { id: dto.sedeId } }),
      this.prisma.medicamento.findUnique({ where: { id: dto.medicamentoId } }),
    ]);

    if (!sede || !sede.activa) {
      throw new NotFoundException('La sede seleccionada no existe o está inactiva');
    }

    if (!medicamento) {
      throw new NotFoundException('El medicamento seleccionado no existe');
    }

    // 4. Validar día hábil (lunes a viernes) y horario de apertura/cierre de la sede
    const fechaRecogidaDate = new Date(dto.fechaRecogida);
    const fechaLimite = ReservationRules.validarFechaRecogida(
      fechaRecogidaDate,
      sede,
    );

    // 5. Transacción atómica con bloqueo de fila (FOR UPDATE) en PostgreSQL
    const reservaCreada = await this.prisma.$transaction(async (tx) => {
      // Evitar reservas duplicadas en la misma sede, día y horario (ni del mismo usuario)
      const choqueHorario = await tx.reserva.findFirst({
        where: {
          estado: { in: ['PENDIENTE', 'LISTA_PARA_RETIRO'] },
          fechaRecogida: fechaRecogidaDate,
          OR: [{ userId }, { sedeId: dto.sedeId }],
        },
        include: {
          sede: { select: { nombre: true } },
          medicamento: { select: { nombreGenerico: true } },
        },
      });

      if (choqueHorario) {
        if (choqueHorario.userId === userId) {
          throw new ConflictException(
            `Ya tienes una reserva activa (${choqueHorario.codigoReserva} · ${choqueHorario.medicamento.nombreGenerico}) programada para el ${formatearFechaHoraColombia(fechaRecogidaDate)}. Elige otro horario u otro día hábil.`,
          );
        }

        throw new ConflictException(
          `El horario ${formatearFechaHoraColombia(fechaRecogidaDate)} ya está ocupado en ${choqueHorario.sede.nombre}. Selecciona otra franja horaria.`,
        );
      }

      const rows = await tx.$queryRaw<Array<{ id: number; cantidad: number }>>`
        SELECT id, cantidad
        FROM inventario_sedes
        WHERE sede_id = ${dto.sedeId} AND medicamento_id = ${dto.medicamentoId}
        FOR UPDATE
      `;

      const inventario = rows[0];

      if (!inventario || inventario.cantidad <= 0) {
        const sedesAlternativas = await tx.inventarioSede.findMany({
          where: {
            medicamentoId: dto.medicamentoId,
            sedeId: { not: dto.sedeId },
            cantidad: { gt: 0 },
            sede: { activa: true },
          },
          include: {
            sede: {
              select: {
                id: true,
                nombre: true,
                ciudad: true,
                zona: true,
                direccion: true,
                horaApertura: true,
                horaCierre: true,
              },
            },
          },
        });

        throw new ConflictException({
          message:
            'El stock se agotó hace un instante. Te sugerimos estas sedes disponibles:',
          sedesAlternativas: sedesAlternativas.map((alt) => ({
            sede: alt.sede,
            cantidadDisponible: alt.cantidad,
          })),
        });
      }

      await tx.inventarioSede.update({
        where: { id: inventario.id },
        data: { cantidad: { decrement: 1 } },
      });

      let codigoReserva = ReservationRules.generarCodigoUnico();
      let existeCodigo = await tx.reserva.findUnique({
        where: { codigoReserva },
      });

      while (existeCodigo) {
        codigoReserva = ReservationRules.generarCodigoUnico();
        existeCodigo = await tx.reserva.findUnique({
          where: { codigoReserva },
        });
      }

     const tokenUnico = ReservationRules.generarTokenQrUnico();
      const codigoQr = ReservationRules.generarPayloadQr({
        codigoReserva,
        tokenUnico,
        documentoBeneficiario,
        sedeId: dto.sedeId,
        medicamentoId: dto.medicamentoId,
      });

      return tx.reserva.create({
        data: {
          codigoReserva,
          codigoQr,
          userId,
          dependienteId: dto.dependienteId ?? null,
          sedeId: dto.sedeId,
          medicamentoId: dto.medicamentoId,
          numeroOrdenMedica: dto.numeroOrdenMedica.trim(),
          fechaRecogida: fechaRecogidaDate,
          fechaLimite,
          prorrogaSolicitada: false,
          estado: 'PENDIENTE',
        },
        include: {
          sede: {
            select: {
              id: true,
              nombre: true,
              ciudad: true,
              zona: true,
              direccion: true,
              horaApertura: true,
              horaCierre: true,
            },
          },
          medicamento: {
            select: {
              id: true,
              codigo: true,
              nombreGenerico: true,
              presentacion: true,
              concentracion: true,
              requiereOrden: true,
            },
          },
          dependiente: {
            select: {
              id: true,
              nombres: true,
              apellidos: true,
              tipoDocumento: true,
              numeroDocumento: true,
              parentesco: true,
            },
          },
        },
      });
    });

    await this.notificationsService.create({
      userId,
      tipo: 'CONFIRMACION_RESERVA',
      categoria: 'RESERVA',
      prioridad: 'INFORMATIVA',
      titulo: `Reserva ${reservaCreada.codigoReserva} confirmada`,
      mensaje: `Tu reserva de ${reservaCreada.medicamento.nombreGenerico} en ${reservaCreada.sede.nombre} fue registrada el ${formatearFechaHoraColombia(reservaCreada.createdAt)}. Recogida programada: ${formatearFechaHoraColombia(reservaCreada.fechaRecogida)} (plazo máximo: ${formatearFechaHoraColombia(reservaCreada.fechaLimite)}).`,
      reservaId: reservaCreada.id,
      codigoReserva: reservaCreada.codigoReserva,
      medicamentoId: reservaCreada.medicamento.id,
      medicamentoNombre: reservaCreada.medicamento.nombreGenerico,
      medicamentoCodigo: reservaCreada.medicamento.codigo,
      sedeId: reservaCreada.sede.id,
      sedeNombre: reservaCreada.sede.nombre,
      fechaVencimiento: reservaCreada.fechaLimite,
    });

    return reservaCreada;
  }
}