import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import PDFDocument = require('pdfkit');
import {
  FiltroReporteEps,
  GetAdminDashboardUseCase,
} from './get-admin-dashboard.use-case';

@Injectable()
export class ExportAdminReportUseCase {
  constructor(
    private readonly getAdminDashboardUseCase: GetAdminDashboardUseCase,
  ) {}

  private formatearFechaHoraColombia(): string {
    return new Intl.DateTimeFormat('es-CO', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone: 'America/Bogota',
    }).format(new Date());
  }

  async generarExcel(filtros?: FiltroReporteEps): Promise<Buffer> {
    const data = await this.getAdminDashboardUseCase.execute(filtros);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'FarmaSync EPS';
    workbook.created = new Date();

    const generadoEn = this.formatearFechaHoraColombia();
    const rangoTexto = `${filtros?.fechaInicio ?? 'Inicio'} a ${
      filtros?.fechaFin ?? 'Actual'
    }`;

    const configurarBannerYEncabezado = (
      ws: ExcelJS.Worksheet,
      titulo: string,
      headers: string[],
      widths: number[],
    ) => {
      const totalCols = headers.length;
      ws.mergeCells(1, 1, 1, totalCols);
      const cellTitulo = ws.getCell(1, 1);
      cellTitulo.value = `FarmaSync · ${titulo}`;
      cellTitulo.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
      cellTitulo.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0B1F5C' },
      };
      cellTitulo.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      ws.getRow(1).height = 28;

      ws.mergeCells(2, 1, 2, totalCols);
      const cellMeta = ws.getCell(2, 1);
      cellMeta.value = `Generado: ${generadoEn}   |   Sede: ${data.sedeSeleccionadaNombre}   |   Rango: ${rangoTexto}`;
      cellMeta.font = { size: 9, color: { argb: 'FF334155' } };
      cellMeta.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF1F5FB' },
      };
      cellMeta.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      ws.getRow(2).height = 20;

      const headerRow = ws.getRow(4);
      headerRow.values = headers;
      headerRow.height = 24;
      headerRow.eachCell((cell) => {
        cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF0755D8' },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      });

      widths.forEach((w, i) => {
        ws.getColumn(i + 1).width = w;
      });
    };

    const estilizarFilaDatos = (row: ExcelJS.Row, index: number) => {
      row.height = 20;
      row.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: index % 2 === 0 ? 'FFF8FAFD' : 'FFFFFFFF' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
        cell.alignment = { vertical: 'middle' };
      });
    };

    // Hoja 1: Resumen Ejecutivo EPS
    const wsResumen = workbook.addWorksheet('Resumen EPS');
    configurarBannerYEncabezado(
      wsResumen,
      'Reporte Ejecutivo Administrador EPS',
      ['Indicador de Gestión', 'Valor', 'Interpretación Operativa'],
      [42, 18, 48],
    );

    const filasResumen: Array<[string, string | number, string]> = [
      ['Sedes Activas', data.indicadores.sedesRegistradas, 'Puntos de atención habilitados en red'],
      ['Farmacéuticos Activos', data.indicadores.farmaceuticosActivos, 'Personal dispensador activo'],
      ['Total de Reservas (Demanda)', data.indicadores.reservasTotales, 'Solicitudes registradas en el período'],
      ['Reservas Entregadas', data.efectividad.reservasEntregadas, 'Dispensaciones exitosas al afiliado'],
      ['Reservas En Proceso / Pendientes', data.efectividad.reservasPendientes, 'Pendientes de retiro o listas en farmacia'],
      ['Reservas No Efectuadas (Total)', data.efectividad.reservasNoEfectuadas, 'Total de reservas no concretadas'],
      ['   • Canceladas por paciente', data.efectividad.canceladasUsuario, 'Anulación voluntaria previa al vencimiento'],
      ['   • Expiradas por no retiro', data.efectividad.expiradas, 'Plazo vencido sin reclamar medicamento'],
      ['   • Rechazadas por farmacia', data.efectividad.rechazadasFarmacia, 'Rechazo en validación farmacéutica'],
      ['Reservas con Prórroga (24h)', data.efectividad.reservasConProrroga, 'Solicitudes que extendieron su plazo único'],
      ['Efectividad de Reservas (%)', `${data.efectividad.porcentajeEfectividad}%`, 'Entregadas sobre total de solicitudes'],
      ['Tasa de No Efectividad (%)', `${data.efectividad.porcentajeNoEfectividad}%`, 'Canceladas, expiradas o rechazadas'],
      ['Medicamentos Agotados (Stock 0)', data.indicadores.medicamentosAgotados, 'Quiebre total de inventario (prioridad alta)'],
      ['Medicamentos en Stock Bajo (1-15)', data.indicadores.medicamentosStockBajo, 'Inventario próximo a agotarse'],
      ['Total Alertas de Stock (<= 15)', data.indicadores.medicamentosEnAlerta, 'Total de referencias que requieren atención'],
    ];

    filasResumen.forEach((fila, idx) => {
      const row = wsResumen.getRow(5 + idx);
      row.values = fila;
      estilizarFilaDatos(row, idx);
      row.getCell(1).font = {
        bold: !fila[0].startsWith('   •'),
        size: 10,
        color: { argb: 'FF0F172A' },
      };
      row.getCell(2).font = { bold: true, size: 10, color: { argb: 'FF0B1F5C' } };
      row.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
      row.getCell(3).font = { size: 9, color: { argb: 'FF475569' } };
    });

    // Hoja 2: Desabastecimiento y Desempeño por Sede
    const wsDesabastecimiento = workbook.addWorksheet('Desabastecimiento por Sede');
    configurarBannerYEncabezado(
      wsDesabastecimiento,
      'Desempeño y Abastecimiento por Sede',
      [
        'ID Sede',
        'Sede',
        'Ciudad',
        'Solicitudes',
        'Entregadas',
        'No Efectuadas',
        'Agotados (0)',
        'Stock Bajo (1-15)',
        'Total Alertas',
      ],
      [11, 32, 18, 14, 14, 15, 14, 18, 15],
    );

    data.desabastecimientoPorSede.forEach((sede, idx) => {
      const row = wsDesabastecimiento.getRow(5 + idx);
      row.values = [
        sede.sedeId,
        sede.sedeNombre,
        sede.ciudad,
        sede.solicitudesTotales,
        sede.entregadas,
        sede.noEfectuadas,
        sede.medicamentosAgotados,
        sede.medicamentosStockBajo,
        sede.totalEnAlerta,
      ];
      estilizarFilaDatos(row, idx);
    });

    // Hoja 3: Priorización por Medicamento (Reposición EPS)
    const wsMedicamentos = workbook.addWorksheet('Prioridad Medicamentos');
    configurarBannerYEncabezado(
      wsMedicamentos,
      'Consolidado de Desabastecimiento por Medicamento',
      [
        'Código',
        'Medicamento',
        'Stock Total Red',
        'Sedes Agotadas',
        'Sedes Stock Bajo',
        'Sedes Evaluadas',
        'Prioridad Reposición',
      ],
      [15, 34, 16, 16, 18, 17, 20],
    );

    data.desabastecimientoPorMedicamento.forEach((med, idx) => {
      const row = wsMedicamentos.getRow(5 + idx);
      row.values = [
        med.codigo,
        med.medicamento,
        med.stockTotalRed,
        med.sedesAgotadas,
        med.sedesStockBajo,
        med.sedesEvaluadas,
        med.prioridad,
      ];
      estilizarFilaDatos(row, idx);
      row.getCell(7).font = {
        bold: true,
        color: {
          argb: med.prioridad.startsWith('CRITICO') ? 'FFB91C1C' : 'FFB45309',
        },
      };
    });

    // Hoja 4: Demanda por Fecha y Sede
    const wsDemanda = workbook.addWorksheet('Demanda');
    configurarBannerYEncabezado(
      wsDemanda,
      'Comportamiento de Demanda por Fecha y Sede',
      ['Fecha', 'ID Sede', 'Sede', 'Solicitudes', '% Participación'],
      [16, 12, 34, 15, 18],
    );

    data.demanda.forEach((item, idx) => {
      const pct =
        data.efectividad.totalReservas > 0
          ? `${(
              (item.cantidadSolicitudes / data.efectividad.totalReservas) *
              100
            ).toFixed(1)}%`
          : '0.0%';
      const row = wsDemanda.getRow(5 + idx);
      row.values = [
        item.fecha,
        item.sedeId,
        item.sedeNombre,
        item.cantidadSolicitudes,
        pct,
      ];
      estilizarFilaDatos(row, idx);
    });

    // Hoja 5: Detalle de Alertas de Stock
    const wsAlertas = workbook.addWorksheet('Detalle Alertas Stock');
    configurarBannerYEncabezado(
      wsAlertas,
      'Detalle de Medicamentos en Alerta por Sede',
      ['Nivel', 'Código', 'Medicamento', 'Sede', 'Ciudad', 'Unidades'],
      [13, 15, 32, 32, 18, 13],
    );

    data.alertasStock.forEach((alerta, idx) => {
      const row = wsAlertas.getRow(5 + idx);
      row.values = [
        alerta.nivel,
        alerta.codigoMedicamento,
        alerta.medicamento,
        alerta.sedeNombre,
        alerta.ciudad,
        alerta.unidadesDisponibles,
      ];
      estilizarFilaDatos(row, idx);
      row.getCell(1).font = {
        bold: true,
        color: {
          argb: alerta.nivel === 'CRITICO' ? 'FFB91C1C' : 'FFB45309',
        },
      };
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  async generarPdf(filtros?: FiltroReporteEps): Promise<Buffer> {
    const data = await this.getAdminDashboardUseCase.execute(filtros);

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        margin: 40,
        size: 'A4',
        bufferPages: true,
      });
      const chunks: Buffer[] = [];

      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));

      const margin = 40;
      const pageWidth = doc.page.width - margin * 2; // 515.28 pt en A4
      const generadoEn = this.formatearFechaHoraColombia();
      const rangoTexto = `${filtros?.fechaInicio ?? 'Inicio'} a ${
        filtros?.fechaFin ?? 'Actual'
      }`;

      // Banner superior ejecutivo
      doc.roundedRect(margin, 35, pageWidth, 64, 6).fill('#0B1F5C');
      doc
        .font('Helvetica-Bold')
        .fontSize(15)
        .fillColor('#FFFFFF')
        .text('FarmaSync · Reporte Ejecutivo Administrador EPS', margin + 14, 47);
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor('#DCE8FF')
        .text(
          `Generado: ${generadoEn}   |   Sede: ${data.sedeSeleccionadaNombre}   |   Rango: ${rangoTexto}`,
          margin + 14,
          72,
          { width: pageWidth - 28 },
        );

      let y = 112;

      // 4 Tarjetas KPI resumen
      const tarjetas = [
        {
          titulo: 'DEMANDA TOTAL',
          valor: String(data.efectividad.totalReservas),
          detalle: `${data.efectividad.reservasPendientes} en proceso`,
          color: '#0755D8',
        },
        {
          titulo: 'EFECTIVIDAD',
          valor: `${data.efectividad.porcentajeEfectividad}%`,
          detalle: `${data.efectividad.reservasEntregadas} entregadas`,
          color: '#047857',
        },
        {
          titulo: 'NO EFECTUADAS',
          valor: String(data.efectividad.reservasNoEfectuadas),
          detalle: `${data.efectividad.canceladasUsuario} canc. · ${data.efectividad.expiradas} exp.`,
          color: '#B91C1C',
        },
        {
          titulo: 'ALERTAS STOCK',
          valor: String(data.indicadores.medicamentosEnAlerta),
          detalle: `${data.indicadores.medicamentosAgotados} agotados · ${data.indicadores.medicamentosStockBajo} bajos`,
          color: '#B45309',
        },
      ];

      const gap = 8;
      const cardW = (pageWidth - gap * 3) / 4;
      tarjetas.forEach((card, i) => {
        const x = margin + i * (cardW + gap);
        doc
          .roundedRect(x, y, cardW, 56, 5)
          .fillAndStroke('#F8FAFD', '#D5E2F4');
        doc
          .font('Helvetica-Bold')
          .fontSize(7)
          .fillColor('#64748B')
          .text(card.titulo, x + 9, y + 8, { width: cardW - 18 });
        doc
          .font('Helvetica-Bold')
          .fontSize(15)
          .fillColor(card.color)
          .text(card.valor, x + 9, y + 20, { width: cardW - 18 });
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#475569')
          .text(card.detalle, x + 9, y + 40, { width: cardW - 18 });
      });

      y += 72;

      const asegurarEspacio = (alturaNecesaria: number) => {
        if (y + alturaNecesaria > doc.page.height - 55) {
          doc.addPage();
          y = 42;
        }
      };

      const dibujarTituloSeccion = (titulo: string) => {
        asegurarEspacio(42);
        doc
          .font('Helvetica-Bold')
          .fontSize(11)
          .fillColor('#0B1F5C')
          .text(titulo, margin, y);
        y += 16;
      };

      // 1. Tabla de Efectividad y Operación
      dibujarTituloSeccion('1. Efectividad de Reservas y Gestión Operativa');
      const filasEfectividad: Array<[string, string]> = [
        [
          'Red operativa activa',
          `${data.indicadores.sedesRegistradas} sedes · ${data.indicadores.farmaceuticosActivos} farmacéutico(s)`,
        ],
        [
          'Total de reservas registradas',
          `${data.efectividad.totalReservas}`,
        ],
        [
          'Reservas entregadas exitosamente',
          `${data.efectividad.reservasEntregadas} (${data.efectividad.porcentajeEfectividad}%)`,
        ],
        [
          'Reservas pendientes o listas para retiro',
          `${data.efectividad.reservasPendientes}`,
        ],
        [
          'Reservas no efectuadas — Canceladas por usuario',
          `${data.efectividad.canceladasUsuario}`,
        ],
        [
          'Reservas no efectuadas — Expiradas por vencimiento',
          `${data.efectividad.expiradas}`,
        ],
        [
          'Reservas no efectuadas — Rechazadas por farmacia',
          `${data.efectividad.rechazadasFarmacia}`,
        ],
        [
          'Reservas con prórroga de 24h aplicada',
          `${data.efectividad.reservasConProrroga}`,
        ],
      ];

      filasEfectividad.forEach(([indicador, valor], idx) => {
        asegurarEspacio(18);
        doc
          .rect(margin, y, pageWidth, 18)
          .fill(idx % 2 === 0 ? '#F8FAFD' : '#FFFFFF');
        doc
          .font('Helvetica')
          .fontSize(8.5)
          .fillColor('#1E293B')
          .text(indicador, margin + 8, y + 5, { width: 340 });
        doc
          .font('Helvetica-Bold')
          .fontSize(8.5)
          .fillColor('#0F172A')
          .text(valor, margin + 350, y + 5, {
            width: pageWidth - 358,
            align: 'right',
          });
        y += 18;
      });

      y += 14;

      // 2. Tabla de Desabastecimiento y Demanda por Sede
      dibujarTituloSeccion('2. Desabastecimiento y Demanda por Sede');
      if (data.desabastecimientoPorSede.length === 0) {
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#475569')
          .text('No se registran sedes para los filtros seleccionados.', margin, y);
        y += 18;
      } else {
        asegurarEspacio(40);
        doc.rect(margin, y, pageWidth, 20).fill('#0755D8');
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
        doc.text('Sede / Ciudad', margin + 8, y + 6, { width: 205 });
        doc.text('Solic.', margin + 215, y + 6, { width: 45, align: 'right' });
        doc.text('Entreg.', margin + 265, y + 6, { width: 45, align: 'right' });
        doc.text('Agotados', margin + 315, y + 6, { width: 55, align: 'right' });
        doc.text('Stock Bajo', margin + 375, y + 6, { width: 60, align: 'right' });
        doc.text('Total Alertas', margin + 440, y + 6, { width: 67, align: 'right' });
        y += 20;

        data.desabastecimientoPorSede.forEach((sede, idx) => {
          asegurarEspacio(19);
          doc
            .rect(margin, y, pageWidth, 19)
            .fill(idx % 2 === 0 ? '#F8FAFD' : '#FFFFFF');
          doc
            .font('Helvetica-Bold')
            .fontSize(8)
            .fillColor('#1E293B')
            .text(`${sede.sedeNombre} (${sede.ciudad})`, margin + 8, y + 5, {
              width: 205,
              lineBreak: false,
            });
          doc
            .font('Helvetica')
            .text(String(sede.solicitudesTotales), margin + 215, y + 5, {
              width: 45,
              align: 'right',
            });
          doc.text(String(sede.entregadas), margin + 265, y + 5, {
            width: 45,
            align: 'right',
          });
          doc
            .font('Helvetica-Bold')
            .fillColor(sede.medicamentosAgotados > 0 ? '#B91C1C' : '#334155')
            .text(String(sede.medicamentosAgotados), margin + 315, y + 5, {
              width: 55,
              align: 'right',
            });
          doc
            .fillColor(sede.medicamentosStockBajo > 0 ? '#B45309' : '#334155')
            .text(String(sede.medicamentosStockBajo), margin + 375, y + 5, {
              width: 60,
              align: 'right',
            });
          doc
            .fillColor('#0F172A')
            .text(String(sede.totalEnAlerta), margin + 440, y + 5, {
              width: 67,
              align: 'right',
            });
          y += 19;
        });
      }

      y += 14;

      // 3. Tabla de Priorización de Reposición por Medicamento
      dibujarTituloSeccion('3. Priorización de Reposición por Medicamento');
      if (data.desabastecimientoPorMedicamento.length === 0) {
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#047857')
          .text('No hay medicamentos con desabastecimiento en la red.', margin, y);
        y += 18;
      } else {
        asegurarEspacio(40);
        doc.rect(margin, y, pageWidth, 20).fill('#0755D8');
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
        doc.text('Medicamento', margin + 8, y + 6, { width: 215 });
        doc.text('Stock Red', margin + 225, y + 6, { width: 55, align: 'right' });
        doc.text('Agotado en', margin + 285, y + 6, { width: 65, align: 'right' });
        doc.text('Stock Bajo', margin + 355, y + 6, { width: 60, align: 'right' });
        doc.text('Prioridad', margin + 420, y + 6, { width: 87, align: 'right' });
        y += 20;

        data.desabastecimientoPorMedicamento.forEach((med, idx) => {
          asegurarEspacio(19);
          doc
            .rect(margin, y, pageWidth, 19)
            .fill(idx % 2 === 0 ? '#F8FAFD' : '#FFFFFF');
          doc
            .font('Helvetica-Bold')
            .fontSize(8)
            .fillColor('#1E293B')
            .text(`${med.medicamento} (${med.codigo})`, margin + 8, y + 5, {
              width: 215,
              lineBreak: false,
            });
          doc
            .font('Helvetica')
            .text(`${med.stockTotalRed} und.`, margin + 225, y + 5, {
              width: 55,
              align: 'right',
            });
          doc.text(
            `${med.sedesAgotadas}/${med.sedesEvaluadas} sedes`,
            margin + 285,
            y + 5,
            { width: 65, align: 'right' },
          );
          doc.text(`${med.sedesStockBajo} sedes`, margin + 355, y + 5, {
            width: 60,
            align: 'right',
          });
          doc
            .font('Helvetica-Bold')
            .fillColor(
              med.prioridad.startsWith('CRITICO') ? '#B91C1C' : '#B45309',
            )
            .text(med.prioridad, margin + 420, y + 5, {
              width: 87,
              align: 'right',
            });
          y += 19;
        });
      }

      y += 14;

      // 4. Tabla de Comportamiento de Demanda por Fecha y Sede
      dibujarTituloSeccion('4. Comportamiento de Demanda por Fecha y Sede');
      if (data.demanda.length === 0) {
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#475569')
          .text('Sin solicitudes registradas en el periodo.', margin, y);
        y += 18;
      } else {
        asegurarEspacio(40);
        doc.rect(margin, y, pageWidth, 20).fill('#0755D8');
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
        doc.text('Fecha', margin + 8, y + 6, { width: 85 });
        doc.text('Sede', margin + 98, y + 6, { width: 270 });
        doc.text('Solicitudes', margin + 370, y + 6, { width: 65, align: 'right' });
        doc.text('% Demanda', margin + 440, y + 6, { width: 67, align: 'right' });
        y += 20;

        for (const [idx, item] of data.demanda.slice(0, 35).entries()) {
          asegurarEspacio(18);
          const pct =
            data.efectividad.totalReservas > 0
              ? `${(
                  (item.cantidadSolicitudes / data.efectividad.totalReservas) *
                  100
                ).toFixed(1)}%`
              : '0.0%';

          doc
            .rect(margin, y, pageWidth, 18)
            .fill(idx % 2 === 0 ? '#F8FAFD' : '#FFFFFF');
          doc
            .font('Helvetica')
            .fontSize(8)
            .fillColor('#1E293B')
            .text(item.fecha, margin + 8, y + 5, { width: 85, lineBreak: false });
          doc.text(item.sedeNombre, margin + 98, y + 5, {
            width: 270,
            lineBreak: false,
          });
          doc
            .font('Helvetica-Bold')
            .text(String(item.cantidadSolicitudes), margin + 370, y + 5, {
              width: 65,
              align: 'right',
            });
          doc
            .font('Helvetica')
            .text(pct, margin + 440, y + 5, { width: 67, align: 'right' });
          y += 18;
        }
      }

      y += 14;

      // 5. Tabla de Detalle de Medicamentos en Alerta por Sede
      dibujarTituloSeccion('5. Detalle de Medicamentos en Desabastecimiento / Alerta');
      if (data.alertasStock.length === 0) {
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#047857')
          .text('No hay medicamentos en desabastecimiento o alerta.', margin, y);
      } else {
        asegurarEspacio(40);
        doc.rect(margin, y, pageWidth, 20).fill('#0755D8');
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
        doc.text('Nivel', margin + 8, y + 6, { width: 58 });
        doc.text('Medicamento', margin + 70, y + 6, { width: 175 });
        doc.text('Sede / Ciudad', margin + 250, y + 6, { width: 195 });
        doc.text('Stock', margin + 450, y + 6, { width: 57, align: 'right' });
        y += 20;

        for (const [idx, alerta] of data.alertasStock.slice(0, 45).entries()) {
          asegurarEspacio(18);
          doc
            .rect(margin, y, pageWidth, 18)
            .fill(idx % 2 === 0 ? '#F8FAFD' : '#FFFFFF');
          doc
            .font('Helvetica-Bold')
            .fontSize(7.5)
            .fillColor(alerta.nivel === 'CRITICO' ? '#B91C1C' : '#B45309')
            .text(alerta.nivel, margin + 8, y + 5, { width: 58, lineBreak: false });
          doc
            .font('Helvetica-Bold')
            .fontSize(8)
            .fillColor('#1E293B')
            .text(alerta.medicamento, margin + 70, y + 5, {
              width: 175,
              lineBreak: false,
            });
          doc
            .font('Helvetica')
            .fillColor('#475569')
            .text(`${alerta.sedeNombre} (${alerta.ciudad})`, margin + 250, y + 5, {
              width: 195,
              lineBreak: false,
            });
          doc
            .font('Helvetica-Bold')
            .fillColor(alerta.nivel === 'CRITICO' ? '#B91C1C' : '#B45309')
            .text(`${alerta.unidadesDisponibles} und.`, margin + 450, y + 5, {
              width: 57,
              align: 'right',
            });
          y += 18;
        }
      }

      // Pie de página con numeración
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(i);
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor('#64748B')
          .text(
            `FarmaSync · Gestión Farmacéutica EPS — Página ${i + 1} de ${range.count}`,
            margin,
            doc.page.height - 32,
            { width: pageWidth, align: 'center' },
          );
      }

      doc.end();
    });
  }
}