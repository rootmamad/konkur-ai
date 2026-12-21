import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import {
  QuestionType,
  SUPPORTED_QUESTION_TYPES,
} from '../enums/question-type.enum';

export class CreateQuestionDto {
  @IsString()
  @IsNotEmpty()
  text: string;

  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  options?: string[];

  @IsInt()
  @Min(0)
  @Max(3)
  @IsOptional()
  correctOptionIndex?: number;

  @IsString()
  @IsNotEmpty()
  subject: string;

  @IsString()
  @IsNotEmpty()
  topic: string;

  @IsInt()
  @Min(1)
  @Max(5)
  difficulty: number;

  @IsString()
  @IsOptional()
  explanation?: string;

  @ApiProperty({
    enum: SUPPORTED_QUESTION_TYPES,
    example: QuestionType.MULTIPLE_CHOICE,
  })
  @IsIn([...SUPPORTED_QUESTION_TYPES])
  questionType: QuestionType;
}
export class UpdateQuestionDto {
  @IsString()
  @IsOptional()
  text?: string;

  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  options?: string[];

  @IsInt()
  @Min(0)
  @Max(3)
  @IsOptional()
  correctOptionIndex?: number;

  @IsString()
  @IsOptional()
  subject?: string;

  @IsString()
  @IsOptional()
  topic?: string;

  @IsInt()
  @Min(1)
  @Max(5)
  @IsOptional()
  difficulty?: number;

  @IsString()
  @IsOptional()
  explanation?: string;

  @ApiProperty({
    enum: SUPPORTED_QUESTION_TYPES,
    example: QuestionType.MULTIPLE_CHOICE,
    required: false,
  })
  @IsIn([...SUPPORTED_QUESTION_TYPES])
  @IsOptional()
  questionType?: QuestionType;
}
