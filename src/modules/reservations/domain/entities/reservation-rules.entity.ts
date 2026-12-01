import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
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
  static readonly HORAS_MINIMAS_CANCELACION = 2;

  static generarCodigoUnico(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let sufijo = '';
    for (let i = 0; i < 4; i++) {
      sufijo += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `FS-${sufijo}`;
  }

  static generarTokenQrUnico(): string {
    return randomUUID();
  }

  static generarPayloadQr(data: {
    codigoReserva: string;
    tokenUnico: string;
    documentoBeneficiario: string;
    sedeId: number;
    medicamentoId: number;
  }): string {
    return JSON.stringify({
      app: 'FarmaSync',
      codigo: data.codigoReserva,
      token: data.tokenUnico,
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

    // La fecha límite inicial es exactamente el día y la hora elegida para recoger
    return new Date(fechaRecogida.getTime());
  }

  static obtenerSiguienteDiaHabilColombia(fechaBase: Date): {
    year: number;
    month: number;
    day: number;
    isoDate: string;
  } {
    const partes = obtenerPartesColombia(fechaBase);
    let cursor = crearFechaColombia(partes.year, partes.month, partes.day, 12, 0);

    for (let i = 0; i < 30; i++) {
      cursor = new Date(cursor.getTime() + 86_400_000);
      const p = obtenerPartesColombia(cursor);
      const esFinDeSemana = p.weekday === 'Sat' || p.weekday === 'Sun';
      if (!esFinDeSemana && !esFestivoColombia(cursor)) {
        const isoDate = `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
        return { year: p.year, month: p.month, day: p.day, isoDate };
      }
    }

    throw new BadRequestException(
      'No fue posible determinar el siguiente día hábil disponible',
    );
  }

  static generarFranjasSede(
    sede: HorarioSede,
    intervaloMinutos = 30,
  ): Array<{ value: string; label: string }> {
    const inicio = horaAMinutos(sede.horaApertura);
    const fin = horaAMinutos(sede.horaCierre);
    const franjas: Array<{ value: string; label: string }> = [];

    for (let mins = inicio; mins <= fin; mins += intervaloMinutos) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      franjas.push({
        value,
        label: formatearHoraColombia(value),
      });
    }

    return franjas;
  }

  static validarPuedeSolicitarProrroga(
    reserva: {
      estado: string;
      prorrogaSolicitada: boolean;
      fechaRecogida: Date;
      fechaLimite: Date;
    },
    horaElegida: string,
    sede: HorarioSede,
    ahora: Date = new Date(),
  ): Date {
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
    const siguienteDia = this.obtenerSiguienteDiaHabilColombia(base);

    const minutosElegidos = horaAMinutos(horaElegida);
    const minutosApertura = horaAMinutos(sede.horaApertura);
    const minutosCierre = horaAMinutos(sede.horaCierre);

    if (minutosElegidos < minutosApertura || minutosElegidos > minutosCierre) {
      throw new BadRequestException(
        `La hora debe estar dentro del horario de ${sede.nombre} (${formatearHoraColombia(
          sede.horaApertura,
        )} a ${formatearHoraColombia(sede.horaCierre)})`,
      );
    }

    const horaNum = Math.floor(minutosElegidos / 60);
    const minNum = minutosElegidos % 60;
    const nuevaFecha = crearFechaColombia(
      siguienteDia.year,
      siguienteDia.month,
      siguienteDia.day,
      horaNum,
      minNum,
    );

    if (nuevaFecha.getTime() <= ahora.getTime()) {
      throw new BadRequestException(
        'La hora seleccionada para la prórroga debe ser posterior al momento actual',
      );
    }

    return nuevaFecha;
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
