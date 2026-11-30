import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/shared/database/prisma.service';

export interface FiltroReporteEps {
  sedeId?: number;
  fechaInicio?: string;
  fechaFin?: string;
}

@Injectable()
export class GetAdminDashboardUseCase {
  constructor(private readonly prisma: PrismaService) {}

  async execute(filtros?: FiltroReporteEps) {
    const whereReservas = {
      ...(filtros?.sedeId ? { sedeId: filtros.sedeId } : {}),
      ...(filtros?.fechaInicio || filtros?.fechaFin
        ? {
            createdAt: {
              ...(filtros.fechaInicio
                ? { gte: new Date(`${filtros.fechaInicio}T00:00:00-05:00`) }
                : {}),
              ...(filtros.fechaFin
                ? { lte: new Date(`${filtros.fechaFin}T23:59:59.999-05:00`) }
                : {}),
            },
          }
        : {}),
    };

    const [
      sedes,
      farmaceuticosActivos,
      inventariosActivos,
      reservas,
    ] = await Promise.all([
      this.prisma.sede.findMany({
        orderBy: { id: 'asc' },
        select: {
          id: true,
          nombre: true,
          direccion: true,
          ciudad: true,
          activa: true,
        },
      }),
      this.prisma.user.count({
        where: {
          activo: true,
          role: { name: 'FARMACEUTICO' },
          ...(filtros?.sedeId ? { sedeId: filtros.sedeId } : {}),
        },
      }),
      this.prisma.inventarioSede.findMany({
        where: {
          sede: { activa: true },
          ...(filtros?.sedeId ? { sedeId: filtros.sedeId } : {}),
        },
        include: {
          sede: {
            select: {
              nombre: true,
              ciudad: true,
            },
          },
          medicamento: {
            select: {
              id: true,
              codigo: true,
              nombreGenerico: true,
              concentracion: true,
            },
          },
        },
        orderBy: { cantidad: 'asc' },
      }),
      this.prisma.reserva.findMany({
        where: whereReservas,
        select: {
          sedeId: true,
          estado: true,
          prorrogaSolicitada: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const inventariosEnAlerta = inventariosActivos.filter(
      (item) => item.cantidad <= 15,
    );

    const alertasStock = inventariosEnAlerta.map((item) => {
      const nombre = [
        item.medicamento.nombreGenerico,
        item.medicamento.concentracion,
      ]
        .filter(Boolean)
        .join(' ');

      return {
        id: item.id,
        codigoMedicamento: item.medicamento.codigo,
        medicamento: nombre,
        sedeId: item.sedeId,
        sedeNombre: item.sede.nombre,
        ciudad: item.sede.ciudad,
        unidadesDisponibles: item.cantidad,
        nivel: item.cantidad === 0 ? ('CRITICO' as const) : ('BAJO' as const),
      };
    });

    // Agrupación por medicamento para priorización de compras/reposición EPS
    const mapaMedicamentos = new Map<
      number,
      {
        medicamentoId: number;
        codigo: string;
        medicamento: string;
        stockTotalRed: number;
        sedesAgotadas: number;
        sedesStockBajo: number;
        sedesEvaluadas: number;
        prioridad: 'CRITICO GLOBAL' | 'CRITICO PARCIAL' | 'STOCK BAJO';
      }
    >();

    for (const item of inventariosActivos) {
      const nombre = [
        item.medicamento.nombreGenerico,
        item.medicamento.concentracion,
      ]
        .filter(Boolean)
        .join(' ');

      const actual = mapaMedicamentos.get(item.medicamento.id) ?? {
        medicamentoId: item.medicamento.id,
        codigo: item.medicamento.codigo,
        medicamento: nombre,
        stockTotalRed: 0,
        sedesAgotadas: 0,
        sedesStockBajo: 0,
        sedesEvaluadas: 0,
        prioridad: 'STOCK BAJO' as const,
      };

      actual.stockTotalRed += item.cantidad;
      actual.sedesEvaluadas += 1;
      if (item.cantidad === 0) {
        actual.sedesAgotadas += 1;
      } else if (item.cantidad <= 15) {
        actual.sedesStockBajo += 1;
      }

      if (
        actual.sedesAgotadas > 0 &&
        actual.sedesAgotadas === actual.sedesEvaluadas
      ) {
        actual.prioridad = 'CRITICO GLOBAL';
      } else if (actual.sedesAgotadas > 0) {
        actual.prioridad = 'CRITICO PARCIAL';
      } else {
        actual.prioridad = 'STOCK BAJO';
      }

      mapaMedicamentos.set(item.medicamento.id, actual);
    }

    const desabastecimientoPorMedicamento = Array.from(
      mapaMedicamentos.values(),
    )
      .filter((m) => m.sedesAgotadas > 0 || m.sedesStockBajo > 0)
      .sort(
        (a, b) =>
          b.sedesAgotadas - a.sedesAgotadas ||
          b.sedesStockBajo - a.sedesStockBajo ||
          a.stockTotalRed - b.stockTotalRed,
      );

    const sedesFiltradas = filtros?.sedeId
      ? sedes.filter((s) => s.id === filtros.sedeId)
      : sedes;

    const totalReservas = reservas.length;

    const desabastecimientoPorSede = sedesFiltradas.map((sede) => {
      const alertasSede = alertasStock.filter((a) => a.sedeId === sede.id);
      const agotados = alertasSede.filter((a) => a.nivel === 'CRITICO').length;
      const stockBajo = alertasSede.filter((a) => a.nivel === 'BAJO').length;
      const reservasSede = reservas.filter((r) => r.sedeId === sede.id);
      const entregadasSede = reservasSede.filter(
        (r) => r.estado === 'ENTREGADA',
      ).length;
      const noEfectuadasSede = reservasSede.filter((r) =>
        ['CANCELADA_USUARIO', 'EXPIRADA', 'RECHAZADA_FARMACIA'].includes(
          r.estado,
        ),
      ).length;

      return {
        sedeId: sede.id,
        sedeNombre: sede.nombre,
        ciudad: sede.ciudad,
        solicitudesTotales: reservasSede.length,
        entregadas: entregadasSede,
        noEfectuadas: noEfectuadasSede,
        medicamentosAgotados: agotados,
        medicamentosStockBajo: stockBajo,
        totalEnAlerta: alertasSede.length,
      };
    });

    const reservasEntregadas = reservas.filter(
      (r) => r.estado === 'ENTREGADA',
    ).length;
    const canceladasUsuario = reservas.filter(
      (r) => r.estado === 'CANCELADA_USUARIO',
    ).length;
    const expiradas = reservas.filter((r) => r.estado === 'EXPIRADA').length;
    const rechazadasFarmacia = reservas.filter(
      (r) => r.estado === 'RECHAZADA_FARMACIA',
    ).length;
    const reservasNoEfectuadas =
      canceladasUsuario + expiradas + rechazadasFarmacia;

    const reservasPendientes = reservas.filter(
      (r) => r.estado === 'PENDIENTE' || r.estado === 'LISTA_PARA_RETIRO',
    ).length;
    const reservasConProrroga = reservas.filter(
      (r) => r.prorrogaSolicitada,
    ).length;

    const porcentajeEfectividad =
      totalReservas > 0
        ? Number(((reservasEntregadas / totalReservas) * 100).toFixed(2))
        : 0;
    const porcentajeNoEfectividad =
      totalReservas > 0
        ? Number(((reservasNoEfectuadas / totalReservas) * 100).toFixed(2))
        : 0;

    const mapaSedes = new Map(sedes.map((s) => [s.id, s.nombre]));
    const mapaDemanda = new Map<
      string,
      {
        fecha: string;
        sedeId: number;
        sedeNombre: string;
        cantidadSolicitudes: number;
      }
    >();

    for (const reserva of reservas) {
      const fecha = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
      }).format(reserva.createdAt);
      const clave = `${fecha}__${reserva.sedeId}`;
      const actual = mapaDemanda.get(clave);

      if (actual) {
        actual.cantidadSolicitudes += 1;
      } else {
        mapaDemanda.set(clave, {
          fecha,
          sedeId: reserva.sedeId,
          sedeNombre: mapaSedes.get(reserva.sedeId) ?? `Sede #${reserva.sedeId}`,
          cantidadSolicitudes: 1,
        });
      }
    }

    const demanda = Array.from(mapaDemanda.values()).sort((a, b) =>
      a.fecha.localeCompare(b.fecha),
    );

    const sedeSeleccionadaNombre = filtros?.sedeId
      ? (mapaSedes.get(filtros.sedeId) ?? `Sede #${filtros.sedeId}`)
      : 'Todas las sedes (Red completa)';

    return {
      sedes,
      sedeSeleccionadaNombre,
      indicadores: {
        farmaceuticosActivos,
        sedesRegistradas: sedes.filter((s) => s.activa).length,
        reservasTotales: totalReservas,
        medicamentosEnAlerta: alertasStock.length,
        medicamentosAgotados: alertasStock.filter((a) => a.nivel === 'CRITICO')
          .length,
        medicamentosStockBajo: alertasStock.filter((a) => a.nivel === 'BAJO')
          .length,
      },
      alertasStock,
      desabastecimientoPorSede,
      desabastecimientoPorMedicamento,
      demanda,
      efectividad: {
        totalReservas,
        reservasEntregadas,
        reservasNoEfectuadas,
        canceladasUsuario,
        expiradas,
        rechazadasFarmacia,
        reservasPendientes,
        reservasConProrroga,
        porcentajeEfectividad,
        porcentajeNoEfectividad,
      },
    };
  }
}