import { BadRequestException } from '@nestjs/common';
import {
  crearFechaColombia,
  esFestivoColombia,
  formatearHoraColombia,
  horaAMinutos,
  obtenerPartesColombia,
} from 'src/shared/utils/colombia-time.util';

export interface HorarioSede {
  nombre: string;
  horaApertura: string;
  horaCierre: string;
}

export class ReservationRules {
  static readonly MAX_RESERVAS_ACTIVAS = 5;
  static readonly HORAS_PRORROGA = 24;
  static readonly HORAS_MINIMAS_CANCELACION = 2;

  static generarCodigoUnico(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let sufijo = '';
    for (let i = 0; i < 4; i++) {
      sufijo += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `FS-${sufijo}`;
  }

  static generarPayloadQr(data: {
    codigoReserva: string;
    documentoBeneficiario: string;
    sedeId: number;
    medicamentoId: number;
  }): string {
    return JSON.stringify({
      app: 'FarmaSync',
      codigo: data.codigoReserva,
      doc: data.documentoBeneficiario,
      sedeId: data.sedeId,
      medId: data.medicamentoId,
    });
  }

  static validarFechaRecogida(
    fechaRecogida: Date,
    sede: HorarioSede,
    ahora: Date = new Date(),
  ): Date {
    if (Number.isNaN(fechaRecogida.getTime())) {
      throw new BadRequestException('La fecha y hora de recogida no son válidas');
    }

    if (fechaRecogida.getTime() < ahora.getTime() - 60_000) {
      throw new BadRequestException(
        'La fecha y hora de recogida no pueden ser anteriores al momento actual',
      );
    }

    const partes = obtenerPartesColombia(fechaRecogida);
    if (partes.weekday === 'Sat' || partes.weekday === 'Sun') {
      throw new BadRequestException(
        'Las reservas solo se permiten en días hábiles, de lunes a viernes',
      );
    }

    if (esFestivoColombia(fechaRecogida)) {
      throw new BadRequestException(
        'No se permiten reservas en días festivos nacionales en Colombia',
      );
    }

    const minutosReserva = partes.hour * 60 + partes.minute;
    const minutosApertura = horaAMinutos(sede.horaApertura);
    const minutosCierre = horaAMinutos(sede.horaCierre);

    if (minutosReserva < minutosApertura || minutosReserva > minutosCierre) {
      throw new BadRequestException(
        `La sede ${sede.nombre} atiende de lunes a viernes de ${formatearHoraColombia(
          sede.horaApertura,
        )} a ${formatearHoraColombia(sede.horaCierre)}`,
      );
    }

    const horaCierreNum = Math.floor(minutosCierre / 60);
    const minCierreNum = minutosCierre % 60;
    return crearFechaColombia(
      partes.year,
      partes.month,
      partes.day,
      horaCierreNum,
      minCierreNum,
    );
  }

  static validarPuedeSolicitarProrroga(reserva: {
    estado: string;
    prorrogaSolicitada: boolean;
    fechaLimite: Date;
  }): Date {
    const estadosProrrogables = ['PENDIENTE', 'LISTA_PARA_RETIRO'];
    if (!estadosProrrogables.includes(reserva.estado)) {
      throw new BadRequestException(
        'Solo se puede solicitar prórroga sobre reservas en estado PENDIENTE o LISTA_PARA_RETIRO',
      );
    }

    if (reserva.prorrogaSolicitada) {
      throw new BadRequestException(
        'Ya utilizaste la prórroga única de 24 horas para esta reserva',
      );
    }

    const ahora = new Date();
    if (ahora > reserva.fechaLimite) {
      throw new BadRequestException(
        'La reserva ya superó su fecha límite y no admite prórroga',
      );
    }

    const nuevaFechaLimite = new Date(reserva.fechaLimite);
    nuevaFechaLimite.setHours(
      nuevaFechaLimite.getHours() + this.HORAS_PRORROGA,
    );
    return nuevaFechaLimite;
  }

  static validarPuedeCancelar(reserva: {
    estado: string;
    fechaLimite: Date;
  }): void {
    const estadosCancelables = ['PENDIENTE', 'LISTA_PARA_RETIRO'];
    if (!estadosCancelables.includes(reserva.estado)) {
      throw new BadRequestException(
        'Solo se pueden cancelar reservas en estado PENDIENTE o LISTA_PARA_RETIRO',
      );
    }

    const ahora = new Date();
    const diferenciaMs = reserva.fechaLimite.getTime() - ahora.getTime();
    const dosHorasMs = this.HORAS_MINIMAS_CANCELACION * 60 * 60 * 1000;

    if (diferenciaMs < dosHorasMs) {
      throw new BadRequestException(
        'Solo puedes cancelar voluntariamente hasta 2 horas antes del vencimiento del plazo',
      );
    }
  }
}