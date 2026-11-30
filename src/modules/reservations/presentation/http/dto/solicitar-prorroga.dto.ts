import { IsNotEmpty, IsString, Matches } from 'class-validator';

export class SolicitarProrrogaDto {
  @IsString()
  @IsNotEmpty({ message: 'Debes seleccionar una hora disponible para el día siguiente' })
  @Matches(/^([01]\d|2[0-3]):(00|30)$/, {
    message: 'La hora seleccionada debe tener formato válido (HH:00 o HH:30)',
  })
  horaRecogida!: string;
}
