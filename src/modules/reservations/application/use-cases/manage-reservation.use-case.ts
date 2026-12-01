import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/shared/database/prisma.service';
import { NotificationsService } from '../../../notifications/application/services/notifications.service';
import { ReservationRules } from '../../domain/entities/reservation-rules.entity';
import { crearFechaColombia, formatearFechaHoraColombia, obtenerPartesColombia } from 'src/shared/utils/colombia-time.util';

@Injectable()
export class ManageReservationUseCase {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
  ) {}

  private calcularSla(createdAt: Date) {
    const minutosTranscurridos = Math.floor(
      (Date.now() - new Date(createdAt).getTime()) / 60000,
    );
    const horas = Math.floor(minutosTranscurridos / 60);
    const mins = minutosTranscurridos % 60;
    const tiempoTranscurrido =
      horas > 0 ? `${horas} h ${mins} min` : `${mins} min`;

    let sla: 'Verde' | 'Amarillo' | 'Rojo' = 'Verde';
    if (minutosTranscurridos >= 120) sla = 'Rojo';
    else if (minutosTranscurridos >= 60) sla = 'Amarillo';

    return { minutosTranscurridos, tiempoTranscurrido, sla };
  }

  async findMyReservations(userId: number) {
    return this.prisma.reserva.findMany({
      where: { userId },
      include: {
        sede: {
          select: {
            id: true,
            nombre: true,
            ciudad: true,
            zona: true,
            direccion: true,
          },
        },
        medicamento: {
          select: {
            id: true,
            codigo: true,
            nombreGenerico: true,
            presentacion: true,
            concentracion: true,
          },
        },
        dependiente: {
          select: {
            id: true,
            nombres: true,
            apellidos: true,
            numeroDocumento: true,
            parentesco: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getExtensionAvailability(userId: number, reservaId: number) {
    const reserva = await this.prisma.reserva.findUnique({
      where: { id: reservaId },
      include: {
        sede: {
          select: {
            id: true,
            nombre: true,
            horaApertura: true,
            horaCierre: true,
          },
        },
      },
    });

    if (!reserva) {
      throw new NotFoundException(`Reserva con ID ${reservaId} no encontrada`);
    }

    if (reserva.userId !== userId) {
      throw new ForbiddenException('No tienes permiso sobre esta reserva');
    }

    const ahora = new Date();
    const estadosProrrogables = ['PENDIENTE', 'LISTA_PARA_RETIRO'];
    if (!estadosProrrogables.includes(reserva.estado)) {
      throw new BadRequestException(
        'Solo se puede solicitar prórroga sobre reservas en estado PENDIENTE o LISTA_PARA_RETIRO',
      );
    }

    if (reserva.prorrogaSolicitada) {
      throw new BadRequestException(
        'Ya utilizaste la prórroga única para esta reserva',
      );
    }

    if (ahora > reserva.fechaLimite) {
      throw new BadRequestException(
        'La reserva ya superó su fecha límite y no admite prórroga',
      );
    }

    const base =
      reserva.fechaRecogida.getTime() >= ahora.getTime()
        ? reserva.fechaRecogida
        : ahora;
    const siguienteDia = ReservationRules.obtenerSiguienteDiaHabilColombia(base);

    const inicioDia = crearFechaColombia(
      siguienteDia.year,
      siguienteDia.month,
      siguienteDia.day,
      0,
      0,
    );
    const finDia = crearFechaColombia(
      siguienteDia.year,
      siguienteDia.month,
      siguienteDia.day,
      23,
      59,
    );

    const reservasOcupadas = await this.prisma.reserva.findMany({
      where: {
        id: { not: reserva.id },
        estado: { in: ['PENDIENTE', 'LISTA_PARA_RETIRO'] },
        fechaRecogida: { gte: inicioDia, lte: finDia },
        OR: [{ sedeId: reserva.sedeId }, { userId }],
      },
      select: { fechaRecogida: true },
    });

    const horasOcupadas = new Set(
      reservasOcupadas.map((r) => {
        const p = obtenerPartesColombia(r.fechaRecogida);
        return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
      }),
    );

    const todasLasFranjas = ReservationRules.generarFranjasSede(reserva.sede, 30);
    const franjas = todasLasFranjas.map((f) => {
      const [hh, mm] = f.value.split(':').map(Number);
      const fechaSlot = crearFechaColombia(
        siguienteDia.year,
        siguienteDia.month,
        siguienteDia.day,
        hh,
        mm,
      );
      const disponible =
        !horasOcupadas.has(f.value) && fechaSlot.getTime() > ahora.getTime();
      return {
        value: f.value,
        label: f.label,
        disponible,
      };
    });

    const fechaSiguienteTexto = new Intl.DateTimeFormat('es-CO', {
      timeZone: 'America/Bogota',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(
      crearFechaColombia(
        siguienteDia.year,
        siguienteDia.month,
        siguienteDia.day,
        12,
        0,
      ),
    );

    return {
      fechaSiguienteIso: siguienteDia.isoDate,
      fechaSiguienteTexto,
      sedeNombre: reserva.sede.nombre,
      franjas,
      hayDisponibilidad: franjas.some((f) => f.disponible),
    };
  }

  async requestExtension(
    userId: number,
    reservaId: number,
    horaRecogida: string,
  ) {
    const disponibilidad = await this.getExtensionAvailability(userId, reservaId);

    if (!disponibilidad.hayDisponibilidad) {
      throw new BadRequestException(
        'No hay horarios disponibles para el día siguiente en esta sede. No es posible solicitar prórroga.',
      );
    }

    const slotSeleccionado = disponibilidad.franjas.find(
      (f) => f.value === horaRecogida,
    );

    if (!slotSeleccionado || !slotSeleccionado.disponible) {
      throw new BadRequestException(
        'La hora seleccionada ya está reservada o no está disponible. Elige otra franja libre.',
      );
    }

    const reserva = await this.prisma.reserva.findUnique({
      where: { id: reservaId },
      include: {
        sede: {
          select: {
            id: true,
            nombre: true,
            direccion: true,
            horaApertura: true,
            horaCierre: true,
          },
        },
      },
    });

    if (!reserva) {
      throw new NotFoundException(`Reserva con ID ${reservaId} no encontrada`);
    }

    const nuevaFecha = ReservationRules.validarPuedeSolicitarProrroga(
      {
        estado: reserva.estado,
        prorrogaSolicitada: reserva.prorrogaSolicitada,
        fechaRecogida: reserva.fechaRecogida,
        fechaLimite: reserva.fechaLimite,
      },
      horaRecogida,
      reserva.sede,
    );

    const actualizada = await this.prisma.reserva.update({
      where: { id: reservaId },
      data: {
        fechaRecogida: nuevaFecha,
        fechaLimite: nuevaFecha,
        prorrogaSolicitada: true,
        recordatorio24hEnviado: false,
        recordatorio2hEnviado: false,
      },
      include: {
        sede: { select: { id: true, nombre: true, direccion: true } },
        medicamento: {
          select: { id: true, codigo: true, nombreGenerico: true, presentacion: true },
        },
      },
    });

    await this.notificationsService.create({
      userId,
      tipo: 'PRORROGA',
      categoria: 'RESERVA',
      prioridad: 'INFORMATIVA',
      titulo: `Prórroga aplicada a ${actualizada.codigoReserva}`,
      mensaje: `Se reprogramó la recogida de ${actualizada.medicamento.nombreGenerico} en ${actualizada.sede.nombre} para el ${formatearFechaHoraColombia(actualizada.fechaLimite)} (nueva fecha límite).`,
      reservaId: actualizada.id,
      codigoReserva: actualizada.codigoReserva,
      medicamentoId: actualizada.medicamento.id,
      medicamentoNombre: actualizada.medicamento.nombreGenerico,
      medicamentoCodigo: actualizada.medicamento.codigo,
      sedeId: actualizada.sede.id,
      sedeNombre: actualizada.sede.nombre,
      fechaVencimiento: actualizada.fechaLimite,
    });

    return actualizada;
  }

  async cancelByUser(userId: number, reservaId: number) {
    const reserva = await this.prisma.reserva.findUnique({
      where: { id: reservaId },
    });

    if (!reserva) {
      throw new NotFoundException(`Reserva con ID ${reservaId} no encontrada`);
    }

    if (reserva.userId !== userId) {
      throw new ForbiddenException('No tienes permiso sobre esta reserva');
    }

    ReservationRules.validarPuedeCancelar({
      estado: reserva.estado,
      fechaLimite: reserva.fechaLimite,
    });

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.reserva.update({
        where: { id: reservaId },
        data: { estado: 'CANCELADA_USUARIO' },
      });

      await tx.inventarioSede.upsert({
        where: {
          sedeId_medicamentoId: {
            sedeId: reserva.sedeId,
            medicamentoId: reserva.medicamentoId,
          },
        },
        update: { cantidad: { increment: 1 } },
        create: {
          sedeId: reserva.sedeId,
          medicamentoId: reserva.medicamentoId,
          cantidad: 1,
        },
      });

      return updated;
    });
  }

  async findBySedeOperacion(userId: number, querySedeId?: number) {
    const empleado = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { sedeId: true, role: { select: { name: true } } },
    });

    const sedeId =
      empleado?.role?.name === 'ADMINISTRADOR_EPS' && querySedeId
        ? querySedeId
        : empleado?.sedeId;

    if (!sedeId) {
      throw new BadRequestException(
        'El usuario no tiene una sede de farmacia asignada',
      );
    }

    const reservas = await this.prisma.reserva.findMany({
      where: {
        sedeId,
        estado: { in: ['PENDIENTE', 'LISTA_PARA_RETIRO'] },
      },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const enriquecidas = reservas.map((r) => ({
      ...r,
      ...this.calcularSla(r.createdAt),
    }));

    const porAlistar = enriquecidas.filter((r) => r.estado === 'PENDIENTE');

    return {
      sedeId,
      totalPorAlistar: porAlistar.length,
      semaforo: {
        Verde: porAlistar.filter((r) => r.sla === 'Verde').length,
        Amarillo: porAlistar.filter((r) => r.sla === 'Amarillo').length,
        Rojo: porAlistar.filter((r) => r.sla === 'Rojo').length,
      },
      pendientesAlistamiento: porAlistar,
      listasParaRetiro: enriquecidas.filter(
        (r) => r.estado === 'LISTA_PARA_RETIRO',
      ),
    };
  }

  async findByCodeForPharmacy(codigo: string) {
    const limpio = codigo.trim().toUpperCase();
    const reserva = await this.prisma.reserva.findUnique({
      where: { codigoReserva: limpio },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
        alistadoPor: { select: { id: true, nombreCompleto: true } },
        entregadoPor: { select: { id: true, nombreCompleto: true } },
      },
    });

    if (!reserva) {
      throw new NotFoundException(`No existe ninguna reserva con código ${limpio}`);
    }

    return {
      ...reserva,
      ...this.calcularSla(reserva.createdAt),
    };
  }

  async markAsReady(
    farmaceuticoId: number,
    codigoReserva: string,
    metodo: 'POS' | 'MANUAL' = 'POS',
  ) {
    const limpio = codigoReserva.trim().toUpperCase();
    const reserva = await this.prisma.reserva.findUnique({
      where: { codigoReserva: limpio },
    });

    if (!reserva) {
      throw new NotFoundException(`Reserva ${limpio} no encontrada`);
    }

    if (reserva.estado !== 'PENDIENTE') {
      throw new BadRequestException(
        `Solo se pueden alistar reservas en estado PENDIENTE (actual: ${reserva.estado})`,
      );
    }

    const actualizada = await this.prisma.reserva.update({
      where: { id: reserva.id },
      data: {
        estado: 'LISTA_PARA_RETIRO',
        metodoAlistamiento: metodo,
        alistadoAt: new Date(),
        alistadoPorId: farmaceuticoId,
      },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
      },
    });

    await this.notificationsService.create({
      userId: actualizada.userId,
      tipo: 'MEDICAMENTO_LISTO',
      categoria: 'RESERVA',
      prioridad: 'IMPORTANTE',
      titulo: `Tu medicamento de la reserva ${actualizada.codigoReserva} ya está listo`,
      mensaje: `El paquete con ${actualizada.medicamento.nombreGenerico} ha sido rotulado en ${actualizada.sede.nombre}. Puedes acercarte a ventanilla con tu código QR antes de ${actualizada.fechaLimite.toLocaleString('es-CO')}.`,
      reservaId: actualizada.id,
      codigoReserva: actualizada.codigoReserva,
      medicamentoId: actualizada.medicamentoId,
      medicamentoNombre: actualizada.medicamento.nombreGenerico,
      medicamentoCodigo: actualizada.medicamento.codigo,
      sedeId: actualizada.sedeId,
      sedeNombre: actualizada.sede.nombre,
      fechaVencimiento: actualizada.fechaLimite,
    });

    return actualizada;
  }

  async markAsDelivered(codigoReserva: string, farmaceuticoId?: number) {
    const limpio = codigoReserva.trim().toUpperCase();
    const reserva = await this.prisma.reserva.findUnique({
      where: { codigoReserva: limpio },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
      },
    });

    if (!reserva) {
      throw new NotFoundException(
        `No existe ninguna reserva con el código ${limpio}`,
      );
    }

    if (
      reserva.estado !== 'PENDIENTE' &&
      reserva.estado !== 'LISTA_PARA_RETIRO'
    ) {
      throw new BadRequestException(
        `La reserva ${reserva.codigoReserva} no puede entregarse porque está en estado ${reserva.estado}`,
      );
    }

    if (new Date() > reserva.fechaLimite) {
      throw new BadRequestException(
        `La reserva ${reserva.codigoReserva} ya se encuentra vencida`,
      );
    }

    const ahora = new Date();
    return this.prisma.reserva.update({
      where: { id: reserva.id },
      data: {
        estado: 'ENTREGADA',
        entregadoAt: ahora,
        entregadoPorId: farmaceuticoId ?? null,
        alistadoAt: reserva.alistadoAt ?? ahora,
        alistadoPorId: reserva.alistadoPorId ?? farmaceuticoId ?? null,
        metodoAlistamiento: reserva.metodoAlistamiento ?? 'DIRECTO_VENTANILLA',
      },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
        entregadoPor: { select: { id: true, nombreCompleto: true } },
      },
    });
  }
  async validateAndConsumeQr(rawQrData: string, farmaceuticoId: number) {
    let parsed: { app?: string; codigo?: string; token?: string };

    try {
      parsed =
        typeof rawQrData === 'string' ? JSON.parse(rawQrData.trim()) : rawQrData;
    } catch {
      throw new BadRequestException(
        'El código QR escaneado no tiene un formato JSON válido de FarmaSync',
      );
    }

    if (parsed?.app !== 'FarmaSync' || !parsed?.codigo || !parsed?.token) {
      throw new BadRequestException(
        'Código QR incompleto, alterado o no pertenece a FarmaSync',
      );
    }

    const limpio = parsed.codigo.trim().toUpperCase();
    const reserva = await this.prisma.reserva.findUnique({
      where: { codigoReserva: limpio },
      include: {
        user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
        dependiente: {
          select: { id: true, nombres: true, apellidos: true, numeroDocumento: true },
        },
        medicamento: true,
        sede: true,
      },
    });

    if (!reserva) {
      throw new NotFoundException(`No existe ninguna reserva con el código ${limpio}`);
    }

    // Verificar que el payload del QR coincida exactamente con el almacenado en BD
    let storedPayload: { token?: string } = {};
    try {
      storedPayload = JSON.parse(reserva.codigoQr);
    } catch {
      storedPayload = {};
    }

    if (!storedPayload.token || storedPayload.token !== parsed.token) {
      throw new ForbiddenException(
        'El token de seguridad del código QR no coincide o es inválido',
      );
    }

    if (reserva.qrUsadoAt || reserva.estado === 'ENTREGADA') {
      throw new ConflictException(
        `Este código QR ya fue utilizado el ${
          reserva.qrUsadoAt ? formatearFechaHoraColombia(reserva.qrUsadoAt) : 'momento de la entrega'
        } y no puede volver a canjearse`,
      );
    }

    if (
      reserva.estado !== 'PENDIENTE' &&
      reserva.estado !== 'LISTA_PARA_RETIRO'
    ) {
      throw new BadRequestException(
        `La reserva ${reserva.codigoReserva} no puede entregarse porque está en estado ${reserva.estado}`,
      );
    }

    if (new Date() > reserva.fechaLimite) {
      throw new BadRequestException(
        `La reserva ${reserva.codigoReserva} ya se encuentra vencida`,
      );
    }

    const ahora = new Date();

    // Actualización atómica: garantiza que el QR solo pueda quemarse una única vez
    const resultado = await this.prisma.reserva.updateMany({
      where: {
        id: reserva.id,
        qrUsadoAt: null,
        estado: { in: ['PENDIENTE', 'LISTA_PARA_RETIRO'] },
      },
      data: {
        qrUsadoAt: ahora,
        estado: 'ENTREGADA',
        entregadoAt: ahora,
        entregadoPorId: farmaceuticoId,
        alistadoAt: reserva.alistadoAt ?? ahora,
        alistadoPorId: reserva.alistadoPorId ?? farmaceuticoId,
        metodoAlistamiento: reserva.metodoAlistamiento ?? 'QR_UNICO',
      },
    });

    if (resultado.count === 0) {
      throw new ConflictException(
        'Este código QR acaba de ser canjeado en otra ventanilla',
      );
    }

    return {
      mensaje: 'Entrega validada exitosamente. Código QR invalidado de forma permanente.',
      codigoReserva: reserva.codigoReserva,
      qrUsadoAt: ahora,
      medicamento: reserva.medicamento,
      sede: reserva.sede,
      paciente: reserva.user,
      dependiente: reserva.dependiente,
    };
  }

  async rejectByPharmacy(
    farmaceuticoId: number,
    codigoReserva: string,
    motivo: string,
  ) {
    const limpio = codigoReserva.trim().toUpperCase();
    const reserva = await this.prisma.reserva.findUnique({
      where: { codigoReserva: limpio },
    });

    if (!reserva) {
      throw new NotFoundException(`Reserva ${limpio} no encontrada`);
    }

    if (
      reserva.estado !== 'PENDIENTE' &&
      reserva.estado !== 'LISTA_PARA_RETIRO'
    ) {
      throw new BadRequestException(
        `No se puede rechazar una reserva en estado ${reserva.estado}`,
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const res = await tx.reserva.update({
        where: { id: reserva.id },
        data: {
          estado: 'RECHAZADA_FARMACIA',
          motivoRechazo: motivo.trim(),
          entregadoPorId: farmaceuticoId,
          entregadoAt: new Date(),
        },
        include: {
          user: { select: { id: true, nombreCompleto: true, numeroDocumento: true } },
          medicamento: true,
          sede: true,
        },
      });

      await tx.inventarioSede.upsert({
        where: {
          sedeId_medicamentoId: {
            sedeId: reserva.sedeId,
            medicamentoId: reserva.medicamentoId,
          },
        },
        update: { cantidad: { increment: 1 } },
        create: {
          sedeId: reserva.sedeId,
          medicamentoId: reserva.medicamentoId,
          cantidad: 1,
        },
      });

      return res;
    });

    // Buscar sedes alternativas activas con unidades disponibles
    const sedesAlternativas = await this.prisma.inventarioSede.findMany({
      where: {
        medicamentoId: reserva.medicamentoId,
        sedeId: { not: reserva.sedeId },
        cantidad: { gt: 0 },
        sede: { activa: true },
      },
      include: {
        sede: { select: { nombre: true, direccion: true } },
      },
      orderBy: { cantidad: 'desc' },
      take: 3,
    });

    const textoAlternativas =
      sedesAlternativas.length > 0
        ? ` Sedes alternativas con disponibilidad: ${sedesAlternativas
            .map((a) => `${a.sede.nombre} (${a.cantidad} und.)`)
            .join(', ')}.`
        : ' Por el momento no hay otras sedes con stock disponible; puedes activar la alerta de reabastecimiento.';

    const esInconsistenciaLote = /lote|vencid|dañad|danad|empaque|averia|avería/i.test(
      motivo,
    );

    await this.notificationsService.create({
      userId: updated.userId,
      tipo: esInconsistenciaLote ? 'INCONSISTENCIA_LOTE' : 'CANCELACION_FARMACIA',
      categoria: 'INCIDENCIA',
      prioridad: 'URGENTE',
      titulo: esInconsistenciaLote
        ? `Inconsistencia de lote en reserva ${updated.codigoReserva}`
        : `Reserva ${updated.codigoReserva} cancelada por la farmacia`,
      mensaje: `La sede ${updated.sede.nombre} liberó tu reserva de ${updated.medicamento.nombreGenerico}. Motivo: ${motivo.trim()}.${textoAlternativas}`,
      reservaId: updated.id,
      codigoReserva: updated.codigoReserva,
      medicamentoId: updated.medicamentoId,
      medicamentoNombre: updated.medicamento.nombreGenerico,
      medicamentoCodigo: updated.medicamento.codigo,
      sedeId: updated.sedeId,
      sedeNombre: updated.sede.nombre,
    });

    return updated;
  }
}