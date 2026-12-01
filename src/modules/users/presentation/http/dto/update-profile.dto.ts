import { IsEmail, IsOptional, IsString, Matches, MinLength } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(3, { message: 'El nombre completo debe tener al menos 3 caracteres' })
  nombreCompleto?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{6,12}$/, {
    message: 'El documento de identidad debe tener entre 6 y 12 dígitos numéricos',
  })
  numeroDocumento?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{7,15}$/, {
    message: 'El teléfono debe tener entre 7 y 15 dígitos numéricos',
  })
  telefono?: string;

  @IsOptional()
  @IsEmail({}, { message: 'Ingresa un correo electrónico válido' })
  correo?: string;
}